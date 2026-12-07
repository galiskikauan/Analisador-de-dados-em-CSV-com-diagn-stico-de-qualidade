/*
 * Datalume · engine.js
 * Motor de análise genérico. Roda dentro de um Web Worker: o arquivo nunca sai do navegador.
 *
 * Fluxo:
 *   0. Amostra (primeiros ~4 MB): detecta separador, codificação, cabeçalho e o tipo de cada coluna;
 *      procura relações entre colunas (fórmulas A × B = C e dependências código → descrição).
 *   1. Leitura 1 (arquivo inteiro): diagnóstico de qualidade e tabelas de referência.
 *   2. Leitura 2 (arquivo inteiro): aplica o tratamento, sinaliza registros e guarda colunas compactas
 *      para perfis, exploração e descobertas.
 * Nenhuma coluna é obrigatória: as regras se adaptam ao que for detectado.
 */
var Motor = (function () {
  'use strict';

  const DIA = 86400000;
  const HOJE = Math.floor(Date.now() / DIA);
  const DIA_MIN = Math.floor(Date.UTC(1900, 0, 1) / DIA);
  const NULO_DATA = -2147483648;
  const LIMITE_DICIONARIO = 200000;
  const LIMITE_VARIANTES = 50000;
  const LIMITE_CHAVES = 3000000;
  const AMOSTRA_BYTES = 4 * 1024 * 1024;
  const AMOSTRA_LINHAS = 5000;
  const RESERVATORIO = 20000;

  const OPCOES_PADRAO = {
    duplicatas: 'sinalizar', unificarGrafias: true, corrigirDescricoes: true,
    recuperarCalculo: true, kExtremo: 3, gerarArquivo: true,
  };

  const NULOS = new Set(['null', 'nan', 'na', 'n/a', 'n.a.', 'n.a', 'none', 'nil', '-', '--', '---', '?', '#n/d', '#n/a',
    '#null!', '#valor!', '#value!', 'undefined', 'vazio', 'sem informacao', 'sem informação', 'nao informado',
    'não informado', '(vazio)', '(null)', '(blank)', 'missing']);

  const REGRAS = [
    { id: 'E1', classe: 'Estrutura', nome: 'Linha com número de colunas diferente do cabeçalho', tratamento: 'Linha ajustada: campos que faltam ficam vazios e os excedentes são descartados', motivo: 'Mantém o registro em vez de descartar a linha inteira', risco: 'Médio: os campos podem estar deslocados' },
    { id: 'P1', classe: 'Padronização', nome: 'Espaços extras no texto', tratamento: 'Remove espaços no início, no fim e repetidos', motivo: '"Ana " e "Ana" seriam contados como valores diferentes', risco: 'Nenhum' },
    { id: 'P2', classe: 'Padronização', nome: 'Vazio disfarçado (NULL, N/A, "-", ...)', tratamento: 'Convertido em vazio real', motivo: 'Esses textos escondem dados ausentes e distorcem contagens', risco: 'Nenhum' },
    { id: 'P3', classe: 'Padronização', nome: 'Mesmo valor escrito de formas diferentes', tratamento: 'Unificado pela grafia mais frequente (ignora maiúsculas, acentos e espaços)', motivo: 'Variações de escrita fragmentam agrupamentos e rankings', risco: 'Baixo' },
    { id: 'V1', classe: 'Validade', nome: 'Valor incompatível com o tipo da coluna', tratamento: 'Valor trocado por vazio; o registro é mantido', motivo: 'Texto em coluna numérica ou de data impede cálculos, mas o restante da linha continua útil', risco: 'Baixo: o valor original fica na auditoria' },
    { id: 'V2', classe: 'Validade', nome: 'Data implausível (antes de 1900 ou mais de 1 ano no futuro)', tratamento: 'Mantida e sinalizada', motivo: 'Pode ser erro de digitação ou uma data futura legítima, como um agendamento', risco: 'Nenhum' },
    { id: 'C1', classe: 'Correção', nome: 'Descrição diferente para o mesmo código', tratamento: 'Usa a descrição predominante do código (só quando ela representa 80% ou mais dos casos)', motivo: 'O código é o identificador estável; a descrição é texto livre', risco: 'Baixo: supõe que o código está correto' },
    { id: 'C2', classe: 'Correção', nome: 'Valor ausente que pode ser calculado', tratamento: 'Calculado pela relação aritmética detectada (por exemplo, C = A × B)', motivo: 'A relação vale para quase todos os registros, então o valor pode ser reconstruído', risco: 'Baixo' },
    { id: 'I1', classe: 'Investigação', nome: 'Relação aritmética não confere', tratamento: 'Mantido e sinalizado', motivo: 'Sem consultar a origem, não dá para saber qual dos três valores está errado', risco: 'Nenhum' },
    { id: 'I2', classe: 'Investigação', nome: 'Valor extremo (muito fora da faixa típica)', tratamento: 'Mantido e sinalizado', motivo: 'Pode ser erro de digitação ou um evento real e raro', risco: 'Nenhum' },
    { id: 'I3', classe: 'Investigação', nome: 'Negativo em coluna quase sempre positiva', tratamento: 'Mantido e sinalizado', motivo: 'Pode ser um estorno legítimo ou um sinal invertido', risco: 'Nenhum' },
    { id: 'U1', classe: 'Unicidade', nome: 'Linha duplicada (todos os campos iguais)', tratamento: 'Sinalizada (ou removida, se você escolher essa opção)', motivo: 'Duplicatas inflam contagens e somas', risco: 'Baixo' },
    { id: 'U2', classe: 'Unicidade', nome: 'Identificador repetido em coluna que deveria ser única', tratamento: 'Mantido e sinalizado', motivo: 'Pode indicar lançamento em dobro ou um problema na chave', risco: 'Nenhum' },
  ];
  const BIT = {};
  REGRAS.forEach((r, i) => { BIT[r.id] = 1 << i; });
  const MASCARA_SINAL = BIT.I1 | BIT.I2 | BIT.I3 | BIT.U1 | BIT.U2 | BIT.V2 | BIT.E1;

  /* ============ utilitários ============ */
  const nf = (c = 0) => new Intl.NumberFormat('pt-BR', { maximumFractionDigits: c, minimumFractionDigits: c });
  const NF0 = nf(0), NF1 = nf(1), NF2 = nf(2);
  function fmt(v, c) {
    if (!Number.isFinite(v)) return '-';
    if (c === undefined) c = Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 1 ? 2 : 4;
    return nf(c).format(v);
  }
  function fmtCompacto(v) {
    if (!Number.isFinite(v)) return '-';
    const a = Math.abs(v);
    if (a >= 1e9) return NF1.format(v / 1e9) + ' bi';
    if (a >= 1e6) return NF1.format(v / 1e6) + ' mi';
    if (a >= 1e4) return NF1.format(v / 1e3) + ' mil';
    return fmt(v);
  }
  const pct = (v, c = 1) => (Number.isFinite(v) ? nf(c).format(v * 100) + '%' : '-');

  function limparTexto(s) {
    let t = s.trim();
    if (t.indexOf('  ') !== -1 || /[\t\u00a0\r\n]/.test(t)) t = t.replace(/[\s\u00a0]+/g, ' ');
    return t;
  }
  const cacheChave = new Map();
  function chave(s) {
    let k = cacheChave.get(s);
    if (k === undefined) {
      k = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
      if (cacheChave.size < 400000) cacheChave.set(s, k);
    }
    return k;
  }
  function ehNulo(t) { return t.length <= 16 && NULOS.has(t.toLowerCase()); }

  const RE_BR = /^[-+]?\d{1,3}(\.\d{3})+(,\d+)?$|^[-+]?\d+(,\d+)?$/;
  const RE_US = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$|^[-+]?\d+(\.\d+)?$/;
  const RE_SCI = /^[-+]?\d+(\.\d+)?e[-+]?\d+$/i;
  function prepNum(s) {
    let t = s, neg = false;
    if (t.charCodeAt(0) === 40 && t.charCodeAt(t.length - 1) === 41) { neg = true; t = t.slice(1, -1); }
    if (/[^\d.,+-]/.test(t)) t = t.replace(/^(r\$|us\$|\$|€|£)\s*/i, '').replace(/\s*%$/, '').replace(/[\s\u00a0]/g, '');
    return { t, neg };
  }
  function parseNum(s, formato) {
    const p = prepNum(s); let t = p.t;
    if (formato === 'br') {
      if (RE_BR.test(t)) t = t.replace(/\./g, '').replace(',', '.');
      else if (!RE_SCI.test(t)) return NaN;
    } else {
      if (RE_US.test(t)) t = t.replace(/,/g, '');
      else if (!RE_SCI.test(t)) return NaN;
    }
    const v = Number(t);
    if (!Number.isFinite(v)) return NaN;
    return p.neg ? -v : v;
  }

  const RE_DMY = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4}|\d{2})(?:$|[ T]\d{1,2}:\d{2})/;
  const RE_YMD = /^(\d{4})[\-\/.](\d{1,2})[\-\/.](\d{1,2})(?:$|[ T]\d{1,2}:\d{2})/;
  function diaUTC(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    const ms = Date.UTC(y, m - 1, d);
    const dt = new Date(ms);
    if (dt.getUTCDate() !== d || dt.getUTCMonth() !== m - 1) return null;
    return Math.floor(ms / DIA);
  }
  function ano2(y) { return y.length === 2 ? (Number(y) < 50 ? 2000 : 1900) + Number(y) : Number(y); }
  function parseData(s, formato) {
    let m;
    if (formato === 'ymd') { m = RE_YMD.exec(s); return m ? diaUTC(+m[1], +m[2], +m[3]) : null; }
    m = RE_DMY.exec(s);
    if (!m) return null;
    return formato === 'mdy' ? diaUTC(ano2(m[3]), +m[1], +m[2]) : diaUTC(ano2(m[3]), +m[2], +m[1]);
  }
  const isoDia = (d) => new Date(d * DIA).toISOString().slice(0, 10);
  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  function balde(dia, grao) {
    const dt = new Date(dia * DIA);
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth();
    switch (grao) {
      case 'dia': return dia;
      case 'semana': return Math.floor((dia + 3) / 7);
      case 'trimestre': return y * 4 + Math.floor(m / 3);
      case 'ano': return y;
      default: return y * 12 + m;
    }
  }
  function rotuloBalde(k, grao) {
    switch (grao) {
      case 'dia': return isoDia(k);
      case 'semana': return 'sem. ' + isoDia(k * 7 - 3);
      case 'trimestre': return `${Math.floor(k / 4)}-T${(k % 4) + 1}`;
      case 'ano': return String(k);
      default: return `${MESES[k % 12]}/${Math.floor(k / 12)}`;
    }
  }

  function hash53(str, seed = 0) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }
  function quantil(ordenado, p) {
    const n = ordenado.length;
    if (!n) return NaN;
    const pos = (n - 1) * p, b = Math.floor(pos), r = pos - b;
    return b + 1 < n ? ordenado[b] + r * (ordenado[b + 1] - ordenado[b]) : ordenado[b];
  }
  function contarEm(mapa, k, v) {
    let m = mapa.get(k);
    if (!m) { m = new Map(); mapa.set(k, m); }
    m.set(v, (m.get(v) || 0) + 1);
  }
  function moda(m) {
    let melhor, max = -1, tot = 0;
    for (const [v, n] of m) { tot += n; if (n > max) { max = n; melhor = v; } }
    return { valor: melhor, n: max, total: tot };
  }
  function csvCampo(s, sep) {
    s = s === undefined || s === null ? '' : String(s);
    return s.indexOf('"') !== -1 || s.indexOf('\n') !== -1 || s.indexOf('\r') !== -1 || s.indexOf(sep) !== -1
      ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /* ============ leitura de CSV ============ */
  function criarParser(sep, aoLer) {
    let resto = '', pendente = null;
    function aspas(s) { let n = 0, i = -1; while ((i = s.indexOf('"', i + 1)) !== -1) n++; return n; }
    function dividir(l) {
      if (l.indexOf('"') === -1) return l.split(sep);
      const out = []; let campo = '', dentro = false;
      for (let i = 0; i < l.length; i++) {
        const ch = l[i];
        if (dentro) {
          if (ch === '"') { if (l[i + 1] === '"') { campo += '"'; i++; } else dentro = false; } else campo += ch;
        } else if (ch === '"') dentro = true;
        else if (ch === sep) { out.push(campo); campo = ''; } else campo += ch;
      }
      out.push(campo);
      return out;
    }
    function linha(l) {
      if (l.charCodeAt(l.length - 1) === 13) l = l.slice(0, -1);
      if (pendente !== null) {
        pendente += '\n' + l;
        if (aspas(pendente) % 2 === 0) { const p = pendente; pendente = null; aoLer(dividir(p)); }
        return;
      }
      if (l === '') return;
      if (l.indexOf('"') !== -1 && aspas(l) % 2 === 1) { pendente = l; return; }
      aoLer(dividir(l));
    }
    return {
      push(txt) {
        const d = resto + txt; let ini = 0, pos;
        while ((pos = d.indexOf('\n', ini)) !== -1) { linha(d.slice(ini, pos)); ini = pos + 1; }
        resto = d.slice(ini);
      },
      end() {
        if (resto) linha(resto);
        resto = '';
        if (pendente !== null) { aoLer(dividir(pendente)); pendente = null; }
      },
    };
  }

  async function detectarFormato(blob) {
    const buf = new Uint8Array(await blob.slice(0, AMOSTRA_BYTES).arrayBuffer());
    let encoding = 'utf-8';
    try { new TextDecoder('utf-8', { fatal: true }).decode(buf, { stream: true }); } catch (e) { encoding = 'windows-1252'; }
    const texto = new TextDecoder(encoding).decode(buf).replace(/^\ufeff/, '');
    const linhas = texto.split(/\r?\n/).filter((l) => l.trim() !== '').slice(0, 40);
    let sep = ',', melhor = -1;
    for (const s of [';', ',', '\t', '|']) {
      const contagens = linhas.map((l) => l.split(s).length - 1);
      const freq = new Map();
      contagens.forEach((c) => freq.set(c, (freq.get(c) || 0) + 1));
      let mod = 0, fm = 0;
      for (const [c, f] of freq) if (f > fm || (f === fm && c > mod)) { mod = c; fm = f; }
      const pontuacao = mod > 0 ? (fm / linhas.length) * 1000 + mod : -1;
      if (pontuacao > melhor) { melhor = pontuacao; sep = s; }
    }
    return { encoding, sep, texto, parcial: blob.size > AMOSTRA_BYTES };
  }

  async function lerAmostra(blob, fmtArq) {
    const linhas = [];
    const ler = (texto, limite) => {
      const p = criarParser(fmtArq.sep, (r) => { if (linhas.length < limite) linhas.push(r); });
      p.push(texto); p.end();
    };
    if (!fmtArq.parcial) { ler(fmtArq.texto, AMOSTRA_LINHAS + 1); return linhas; }
    const JANELA = 900 * 1024;
    const porJanela = Math.floor(AMOSTRA_LINHAS / 5);
    const inicio = fmtArq.texto.slice(0, JANELA);
    ler(inicio.slice(0, inicio.lastIndexOf('\n')), porJanela + 1);
    for (const frac of [0.25, 0.5, 0.75, 1]) {
      const pos = Math.max(JANELA, Math.floor(blob.size * frac) - JANELA);
      const buf = await blob.slice(pos, pos + JANELA).arrayBuffer();
      let t = new TextDecoder(fmtArq.encoding).decode(buf);
      const a = t.indexOf('\n'), b = t.lastIndexOf('\n');
      if (a < 0 || b <= a) continue;
      t = t.slice(a + 1, pos + JANELA >= blob.size ? t.length : b);
      ler(t, linhas.length + porJanela);
    }
    return linhas;
  }

  async function lerArquivo(blob, encoding, aoTexto, aoProgresso) {
    const BLOCO = 8 * 1024 * 1024;
    const dec = new TextDecoder(encoding);
    for (let pos = 0; pos < blob.size; pos += BLOCO) {
      const buf = await blob.slice(pos, pos + BLOCO).arrayBuffer();
      let t = dec.decode(new Uint8Array(buf), { stream: true });
      if (pos === 0) t = t.replace(/^\ufeff/, '');
      aoTexto(t);
      aoProgresso(Math.min(1, (pos + BLOCO) / blob.size));
    }
    const fim = dec.decode();
    if (fim) aoTexto(fim);
  }

  /* ============ inferência ============ */
  const RE_NOME_CODIGO = /(^|[_\s.\-])(id|cod|codigo|código|cd|code|key|chave|matricula|matrícula|cpf|cnpj|cep|telefone|fone|celular|nr|num|numero|número|seq|sku|ean|protocolo)([_\s.\-]|$)|^(id|cd|cod)[A-Z0-9]/i;
  const RE_NOME_DESCRICAO = /(^|[_\s.\-])(ds|desc|descricao|descrição|nome|nm|name|titulo|título|label|rotulo|rótulo)([_\s.\-]|$)/i;
  const BOOLS = new Set(['sim', 'não', 'nao', 's', 'n', 'true', 'false', 'yes', 'no', 'y', 'verdadeiro', 'falso', 'v', 'f', '0', '1', 'ativo', 'inativo']);

  function inferirTipos(nomes, linhas) {
    return nomes.map((nome, k) => {
      const vals = [];
      for (const r of linhas) {
        const v = r[k];
        if (v === undefined) continue;
        const t = v.trim();
        if (t !== '' && !ehNulo(t)) vals.push(t);
      }
      const meta = { nome, idx: k, tipo: 'vazia', formatoNumero: 'us', formatoData: 'dmy', motivoTipo: 'Sem valores preenchidos na amostra' };
      const n = vals.length;
      if (!n) return meta;
      const distintos = new Set(vals.map((v) => v.toLowerCase()));
      const nomeCodigo = RE_NOME_CODIGO.test(nome);
      if (distintos.size <= 2 && [...distintos].every((v) => BOOLS.has(v)) && !(nomeCodigo && distintos.size === 1)) {
        return Object.assign(meta, { tipo: 'booleano', motivoTipo: 'Só dois valores do tipo sim/não' });
      }
      let br = 0, us = 0, brD = 0, usD = 0, sci = 0;
      for (const v of vals) {
        const { t } = prepNum(v);
        const b = RE_BR.test(t), u = RE_US.test(t);
        if (b) br++; if (u) us++; if (b && !u) brD++; if (u && !b) usD++;
        if (RE_SCI.test(t)) sci++;
      }
      meta.formatoNumero = brD > usD ? 'br' : 'us';
      const okNum = (meta.formatoNumero === 'br' ? br : us) + sci;
      let ymd = 0, dm = 0, evD = 0, evM = 0;
      for (const v of vals) {
        if (RE_YMD.test(v)) { ymd++; continue; }
        const m = RE_DMY.exec(v);
        if (m) { dm++; if (+m[1] > 12) evD++; if (+m[2] > 12) evM++; }
      }
      const okData = ymd + dm;
      if (okData / n >= 0.9 && okData >= okNum) {
        const formatoData = ymd >= dm ? 'ymd' : evM > evD ? 'mdy' : 'dmy';
        return Object.assign(meta, { tipo: 'data', formatoData, motivoTipo: `${pct(okData / n)} dos valores da amostra são datas` });
      }
      if (okNum / n >= 0.9) {
        const inteiros = vals.every((v) => /^[-+]?\d+$/.test(v));
        const zeroEsq = vals.some((v) => /^0\d/.test(v));
        if (inteiros && (nomeCodigo || zeroEsq)) {
          return Object.assign(meta, { tipo: 'codigo', motivoTipo: nomeCodigo ? 'Números inteiros com nome de identificador' : 'Números com zeros à esquerda' });
        }
        return Object.assign(meta, { tipo: 'numero', motivoTipo: `${pct(okNum / n)} dos valores são numéricos (formato ${meta.formatoNumero === 'br' ? '1.234,56' : '1,234.56'})` });
      }
      const medio = vals.reduce((s, v) => s + v.length, 0) / n;
      if (nomeCodigo) return Object.assign(meta, { tipo: 'codigo', motivoTipo: 'Nome de identificador' });
      if (distintos.size <= Math.max(30, n * 0.5)) {
        if (medio > 60) return Object.assign(meta, { tipo: 'texto', motivoTipo: 'Texto longo' });
        return Object.assign(meta, { tipo: 'categoria', motivoTipo: `${NF0.format(distintos.size)} valores distintos em ${NF0.format(n)} na amostra` });
      }
      if (medio > 40) return Object.assign(meta, { tipo: 'texto', motivoTipo: 'Texto livre, quase sempre diferente' });
      return Object.assign(meta, { tipo: 'codigo', motivoTipo: 'Valores quase sempre diferentes (identificador)' });
    });
  }

  function valorTipado(meta, bruto) {
    if (bruto === undefined) return null;
    const t = bruto.trim();
    if (t === '' || ehNulo(t)) return null;
    if (meta.tipo === 'numero') { const x = parseNum(t, meta.formatoNumero); return Number.isFinite(x) ? x : null; }
    if (meta.tipo === 'data') return parseData(t, meta.formatoData);
    return limparTexto(t);
  }

  function detectarRelacoes(metas, linhas) {
    const formulas = [], dependencias = [];
    const num = metas.filter((m) => m.tipo === 'numero');
    const colsNum = num.map((m) => linhas.map((r) => valorTipado(m, r[m.idx])));
    const preenc = colsNum.map((c) => c.filter((x) => x !== null).length);
    const ordem = num.map((m, j) => j).sort((a, b) => preenc[b] - preenc[a]).slice(0, 12);
    const porResultado = new Map();
    for (const ia of ordem) for (const ib of ordem) {
      if (ib <= ia) continue;
      for (const ic of ordem) {
        if (ic === ia || ic === ib) continue;
        const A = colsNum[ia], B = colsNum[ib], C = colsNum[ic];
        let validos = 0, ok = 0, cNaoZero = 0, bUm = 0, aUm = 0;
        for (let r = 0; r < A.length; r++) {
          const a = A[r], b = B[r], c = C[r];
          if (a === null || b === null || c === null) continue;
          validos++;
          if (c !== 0) cNaoZero++;
          if (b === 1) bUm++; if (a === 1) aUm++;
          if (Math.abs(a * b - c) <= Math.abs(c) * 0.01 + 0.01) ok++;
        }
        if (validos < 30 || cNaoZero < validos * 0.5 || bUm > validos * 0.9 || aUm > validos * 0.9) continue;
        const taxa = ok / validos;
        if (taxa < 0.75) continue;
        const atual = porResultado.get(ic);
        if (!atual || taxa > atual.taxa) porResultado.set(ic, { a: num[ia].nome, b: num[ib].nome, c: num[ic].nome, taxa, amostra: validos });
      }
    }
    formulas.push(...[...porResultado.values()].sort((x, y) => y.taxa - x.taxa).slice(0, 3));

    const cand = metas.filter((m) => m.tipo === 'codigo' || m.tipo === 'categoria');
    const desc = metas.filter((m) => m.tipo === 'categoria' || m.tipo === 'texto');
    const valores = new Map();
    for (const m of metas) if (m.tipo !== 'numero' && m.tipo !== 'data' && m.tipo !== 'vazia') valores.set(m.idx, linhas.map((r) => valorTipado(m, r[m.idx])));
    const porDescricao = new Map();
    for (const A of cand) for (const B of desc) {
      if (A.idx === B.idx) continue;
      const va = valores.get(A.idx), vb = valores.get(B.idx);
      const mapa = new Map(); let ambos = 0;
      const distB = new Set();
      for (let r = 0; r < va.length; r++) {
        if (va[r] === null || vb[r] === null) continue;
        ambos++; contarEm(mapa, va[r], vb[r]); distB.add(vb[r]);
      }
      if (ambos < 50 || mapa.size < 5 || ambos / mapa.size < 1.5 || distB.size < 3) continue;
      if (!RE_NOME_DESCRICAO.test(B.nome) && distB.size < 10) continue;
      let soma = 0;
      for (const m of mapa.values()) soma += moda(m).n;
      const pureza = soma / ambos;
      if (pureza < 0.97) continue;
      const pont = pureza + (A.tipo === 'codigo' ? 0.01 : 0) + (RE_NOME_CODIGO.test(A.nome) ? 0.01 : 0);
      const atual = porDescricao.get(B.idx);
      if (!atual || pont > atual.pont) porDescricao.set(B.idx, { a: A.nome, b: B.nome, pureza, pont });
    }
    dependencias.push(...[...porDescricao.values()].sort((x, y) => y.pureza - x.pureza).slice(0, 8));
    return { formulas, dependencias };
  }

  function prepararCabecalho(cab, primeiraLinhaDados) {
    const avisos = [];
    const pareceDado = cab.filter((h) => { const t = (h || '').trim(); return t !== '' && (RE_US.test(t) || RE_BR.test(t) || RE_DMY.test(t) || RE_YMD.test(t)); }).length;
    let semCabecalho = false, bruto = cab;
    if (cab.length > 1 && pareceDado / cab.length >= 0.6) {
      semCabecalho = true;
      bruto = cab.map((_, i) => `coluna_${i + 1}`);
      avisos.push('A primeira linha parece conter dados, não nomes de colunas. As colunas foram nomeadas como coluna_1, coluna_2, ...');
    }
    const usados = new Set();
    const nomes = bruto.map((h, i) => {
      let n = limparTexto(String(h || ''));
      if (!n) { n = `coluna_${i + 1}`; avisos.push(`A coluna ${i + 1} não tem nome e foi chamada de ${n}.`); }
      let base = n, c = 1;
      while (usados.has(n.toLowerCase())) { c++; n = `${base}_${c}`; }
      if (n !== base) avisos.push(`O nome "${base}" aparece mais de uma vez; a repetição virou "${n}".`);
      usados.add(n.toLowerCase());
      return n;
    });
    return { nomes, avisos, semCabecalho };
  }

  /* ============ análise ============ */
  async function processar(blob, opcoesEntrada, progresso, nomeArquivo) {
    const op = Object.assign({}, OPCOES_PADRAO, opcoesEntrada || {});
    const k = Number(op.kExtremo) > 0 ? Number(op.kExtremo) : 3;
    progresso = progresso || (() => {});
    const t0 = Date.now();

    /* ---- 0. amostra (início, meio e fim do arquivo) ---- */
    progresso('Lendo amostra e identificando colunas', 0);
    const fmtArq = await detectarFormato(blob);
    const amostra = await lerAmostra(blob, fmtArq);
    if (!amostra.length) throw new Error('O arquivo está vazio.');
    const cab = prepararCabecalho(amostra[0], amostra[1]);
    const largura = amostra[0].length;
    const linhasAmostra = (cab.semCabecalho ? amostra : amostra.slice(1)).filter((r) => r.length === largura);
    if (!linhasAmostra.length) throw new Error('O arquivo tem cabeçalho, mas nenhuma linha de dados.');
    const nc = cab.nomes.length;
    const metas = inferirTipos(cab.nomes, linhasAmostra);
    const rel = detectarRelacoes(metas, linhasAmostra);
    const porNome = new Map(metas.map((m) => [m.nome, m]));

    const formulas = rel.formulas.map((f) => ({ ...f, ia: porNome.get(f.a).idx, ib: porNome.get(f.b).idx, ic: porNome.get(f.c).idx, violacoes: 0, recuperados: 0, recuperaveisAntes: 0 }));
    const deps = rel.dependencias.map((d) => ({ ...d, ia: porNome.get(d.a).idx, ib: porNome.get(d.b).idx, mapa: new Map(), divergentes: 0, ambiguos: 0, corrigidos: 0, preenchidos: 0 }));
    const colChave = metas.filter((m) => m.tipo === 'codigo').map((m) => {
      const vs = linhasAmostra.map((r) => valorTipado(m, r[m.idx])).filter((x) => x !== null);
      return { m, uniq: vs.length ? new Set(vs).size / vs.length : 0 };
    }).filter((x) => x.uniq >= 0.95).sort((a, b) => b.uniq - a.uniq).slice(0, 3).map((x) => x.m.idx);

    /* ---- 1. diagnóstico ---- */
    const est = metas.map((m) => ({
      vazios: 0, marcadores: 0, preenchidos: 0, espacos: 0, invalidos: 0, exInvalidos: [],
      n: 0, soma: 0, somaQ: 0, min: Infinity, max: -Infinity, neg: 0, zeros: 0, res: [], vistos: 0,
      dMin: Infinity, dMax: -Infinity, implausiveis: 0,
      variantes: m.tipo === 'categoria' || m.tipo === 'booleano' ? new Map() : null, estourou: false,
      compSoma: 0, compMax: 0,
      unicos: colChave.includes(m.idx) ? new Set() : null, repetidos: colChave.includes(m.idx) ? new Set() : null,
    }));
    let linhas1 = 0, malformadas = 0, dupBrutas = 0;
    const hashesBrutos = new Set();
    let primeira = !cab.semCabecalho;

    function ajustar(r) {
      if (r.length === nc) return r;
      const v = r.slice(0, nc); while (v.length < nc) v.push('');
      v.malformada = true;
      return v;
    }

    function leitura1(bruta) {
      if (primeira) { primeira = false; return; }
      const v = ajustar(bruta);
      linhas1++;
      if (v.malformada) malformadas++;
      const h = hash53(v.join('\u0001'));
      if (hashesBrutos.has(h)) dupBrutas++; else hashesBrutos.add(h);
      for (let c = 0; c < nc; c++) {
        const e = est[c], m = metas[c];
        const raw = v[c];
        if (raw === '') { e.vazios++; continue; }
        const t = raw.trim();
        if (t === '') { e.vazios++; continue; }
        if (ehNulo(t)) { e.marcadores++; continue; }
        e.preenchidos++;
        let s = t;
        if (t !== raw) e.espacos++;
        else if (t.indexOf('  ') !== -1) e.espacos++;
        switch (m.tipo) {
          case 'numero': {
            const x = parseNum(t, m.formatoNumero);
            if (!Number.isFinite(x)) { e.invalidos++; if (e.exInvalidos.length < 5 && !e.exInvalidos.includes(t)) e.exInvalidos.push(t); break; }
            e.n++; e.soma += x; e.somaQ += x * x;
            if (x < e.min) e.min = x; if (x > e.max) e.max = x;
            if (x < 0) e.neg++; else if (x === 0) e.zeros++;
            e.vistos++;
            if (e.res.length < RESERVATORIO) e.res.push(x);
            else { const j = Math.floor(Math.random() * e.vistos); if (j < RESERVATORIO) e.res[j] = x; }
            break;
          }
          case 'data': {
            const d = parseData(t, m.formatoData);
            if (d === null) { e.invalidos++; if (e.exInvalidos.length < 5 && !e.exInvalidos.includes(t)) e.exInvalidos.push(t); break; }
            if (d < DIA_MIN || d > HOJE + 366) e.implausiveis++;
            else { if (d < e.dMin) e.dMin = d; if (d > e.dMax) e.dMax = d; }
            break;
          }
          case 'categoria': case 'booleano': {
            s = limparTexto(t);
            if (!e.estourou) {
              const kk = chave(s);
              contarEm(e.variantes, kk, s);
              if (e.variantes.size > LIMITE_VARIANTES) e.estourou = true;
            }
            break;
          }
          case 'codigo': {
            s = limparTexto(t);
            if (e.unicos) {
              if (e.unicos.has(s)) e.repetidos.add(s); else if (e.unicos.size < LIMITE_CHAVES) e.unicos.add(s);
            }
            break;
          }
          case 'texto': { const l = t.length; e.compSoma += l; if (l > e.compMax) e.compMax = l; break; }
          default: break;
        }
      }
      for (const d of deps) {
        const a = v[d.ia].trim(), b = v[d.ib].trim();
        if (a === '' || b === '' || ehNulo(a) || ehNulo(b)) continue;
        if (d.mapa.size < 500000 || d.mapa.has(a)) contarEm(d.mapa, limparTexto(a), limparTexto(b));
      }
    }

    const p1 = criarParser(fmtArq.sep, leitura1);
    await lerArquivo(blob, fmtArq.encoding, (t) => p1.push(t), (p) => progresso('Etapa 1 de 2: diagnóstico de qualidade', p));
    p1.end();
    if (!linhas1) throw new Error('Nenhuma linha de dados foi encontrada.');

    /* ---- fechamento do diagnóstico ---- */
    const canon = metas.map(() => null);
    const variacao = metas.map(() => ({ grupos: 0, celulas: 0, exemplos: [] }));
    metas.forEach((m, c) => {
      const e = est[c];
      if (m.tipo === 'numero') {
        const o = Float64Array.from(e.res).sort();
        e.q1 = quantil(o, 0.25); e.q3 = quantil(o, 0.75);
        const iqr = e.q3 - e.q1;
        e.cercas = iqr > 0 ? [e.q1 - k * iqr, e.q3 + k * iqr] : null;
        e.negRaros = e.neg > 0 && e.neg / Math.max(1, e.n) <= 0.02;
        e.res = null;
      }
      if (e.variantes) {
        const mp = new Map();
        for (const [kk, vs] of e.variantes) {
          if (vs.size > 1) {
            const md = moda(vs);
            mp.set(kk, md.valor);
            variacao[c].grupos++;
            variacao[c].celulas += md.total - md.n;
            if (variacao[c].exemplos.length < 4) variacao[c].exemplos.push([...vs.keys()].slice(0, 4));
          }
        }
        canon[c] = mp;
      }
    });
    const canonizar = (c, s) => { const mp = canon[c]; if (!mp || !op.unificarGrafias) return s; const v = mp.get(chave(s)); return v === undefined ? s : v; };
    for (const d of deps) {
      const melhor = new Map();
      for (const [a, m] of d.mapa) {
        const md = moda(m);
        if (md.n / md.total >= 0.8) { melhor.set(a, canonizar(d.ib, md.valor)); d.divergentes += md.total - md.n; } else d.ambiguos++;
      }
      d.mapa = melhor;
    }
    const chaves = colChave.map((c) => {
      const e = est[c];
      const uniq = e.unicos.size / Math.max(1, e.preenchidos);
      const r = { coluna: metas[c].nome, idx: c, unicidade: uniq, repetidos: e.repetidos.size, ehChave: uniq >= 0.99 && e.preenchidos / linhas1 >= 0.95 };
      e.unicos = null;
      if (!r.ehChave) e.repetidos = null;
      return r;
    });

    /* ---- 2. tratamento ---- */
    const N = linhas1;
    const armaz = metas.map((m) => {
      if (m.tipo === 'numero') return { v: new Float64Array(N).fill(NaN) };
      if (m.tipo === 'data') return { v: new Int32Array(N).fill(NULO_DATA) };
      if (m.tipo === 'categoria' || m.tipo === 'booleano' || m.tipo === 'codigo') return { v: new Uint32Array(N), mapa: new Map([['', 0]]), rotulos: ['(vazio)'], cheio: false };
      return null;
    });
    const flags = new Uint16Array(N);
    const contRegra = {}, regraCol = {}, exemplos = {};
    REGRAS.forEach((r) => { contRegra[r.id] = 0; regraCol[r.id] = new Map(); exemplos[r.id] = []; });
    const faltDepois = new Array(nc).fill(0);
    const extremosCol = new Array(nc).fill(0), negCol = new Array(nc).fill(0);
    let dupLimpas = 0, removidas = 0, i = 0, linhaArq = cab.semCabecalho ? 0 : 1;
    const hashesLimpos = new Set();
    const exportar = !!op.gerarArquivo;
    const partes = [], buf = [];
    const colsExport = metas.filter((m) => m.tipo !== 'vazia');
    if (exportar) partes.push(colsExport.map((m) => csvCampo(m.nome, ';')).concat(['_sinalizacoes']).join(';') + '\n');
    const S = new Array(nc), X = new Float64Array(nc);
    primeira = !cab.semCabecalho;

    function marcar(id, c, antes, depois, linhaN) {
      if (c !== null) regraCol[id].set(c, (regraCol[id].get(c) || 0) + 1);
      const ex = exemplos[id];
      if (ex.length < 30) ex.push({ linha: linhaN, coluna: c === null ? '' : typeof c === 'number' ? metas[c].nome : c, antes, depois });
    }

    function leitura2(bruta) {
      if (primeira) { primeira = false; return; }
      linhaArq++;
      const v = ajustar(bruta);
      let f = 0;
      if (v.malformada) { f |= BIT.E1; marcar('E1', null, `${bruta.length} campos`, `${nc} campos`, linhaArq); }
      for (let c = 0; c < nc; c++) {
        const m = metas[c], raw = v[c];
        S[c] = ''; X[c] = NaN;
        if (m.tipo === 'vazia') continue;
        const t = raw.trim();
        if (t === '') continue;
        if (ehNulo(t)) { f |= BIT.P2; marcar('P2', c, raw, '(vazio)', linhaArq); continue; }
        if (m.tipo === 'numero') {
          const x = parseNum(t, m.formatoNumero);
          if (Number.isFinite(x)) X[c] = x;
          else { f |= BIT.V1; marcar('V1', c, raw, '(vazio)', linhaArq); }
          continue;
        }
        if (m.tipo === 'data') {
          const d = parseData(t, m.formatoData);
          if (d === null) { f |= BIT.V1; marcar('V1', c, raw, '(vazio)', linhaArq); continue; }
          X[c] = d;
          if (d < DIA_MIN || d > HOJE + 366) { f |= BIT.V2; marcar('V2', c, raw, raw, linhaArq); }
          continue;
        }
        let s = limparTexto(t);
        if (s !== raw) { f |= BIT.P1; marcar('P1', c, JSON.stringify(raw), JSON.stringify(s), linhaArq); }
        if (m.tipo === 'categoria' || m.tipo === 'booleano') {
          const cv = canonizar(c, s);
          if (cv !== s) { f |= BIT.P3; marcar('P3', c, s, cv, linhaArq); s = cv; }
        }
        S[c] = s;
      }
      if (op.corrigirDescricoes) {
        for (const d of deps) {
          const a = S[d.ia];
          if (a === '') continue;
          const melhor = d.mapa.get(a);
          if (melhor === undefined || S[d.ib] === melhor) continue;
          if (S[d.ib] === '') d.preenchidos++; else d.corrigidos++;
          f |= BIT.C1; marcar('C1', d.ib, S[d.ib] || '(vazio)', melhor, linhaArq);
          S[d.ib] = melhor;
        }
      }
      for (const fm of formulas) {
        const a = X[fm.ia], b = X[fm.ib], c = X[fm.ic];
        const fa = Number.isFinite(a), fb = Number.isFinite(b), fc = Number.isFinite(c);
        if (fa && fb && fc) {
          if (Math.abs(a * b - c) > Math.abs(c) * 0.01 + 0.01) {
            fm.violacoes++; f |= BIT.I1;
            marcar('I1', `${fm.a} × ${fm.b} = ${fm.c}`, `${fmt(a)} × ${fmt(b)} = ${fmt(c)}`, `esperado ${fmt(a * b)}`, linhaArq);
          }
        } else if (fa + fb + fc === 2) {
          let col = null, val = NaN;
          if (!fc) { col = fm.ic; val = a * b; } else if (!fa && b !== 0) { col = fm.ia; val = c / b; } else if (!fb && a !== 0) { col = fm.ib; val = c / a; }
          if (col !== null && Number.isFinite(val)) {
            fm.recuperaveisAntes++;
            if (op.recuperarCalculo) { X[col] = val; fm.recuperados++; f |= BIT.C2; marcar('C2', col, '(vazio)', fmt(val), linhaArq); }
          }
        }
      }
      for (let c = 0; c < nc; c++) {
        const m = metas[c];
        if (m.tipo !== 'numero') continue;
        const x = X[c];
        if (!Number.isFinite(x)) continue;
        const e = est[c];
        if (e.cercas && (x < e.cercas[0] || x > e.cercas[1])) { f |= BIT.I2; extremosCol[c]++; marcar('I2', c, fmt(x), 'mantido', linhaArq); }
        if (e.negRaros && x < 0) { f |= BIT.I3; negCol[c]++; marcar('I3', c, fmt(x), 'mantido', linhaArq); }
      }
      for (const kc of chaves) {
        if (est[kc.idx].repetidos && S[kc.idx] !== '' && est[kc.idx].repetidos.has(S[kc.idx])) { f |= BIT.U2; marcar('U2', kc.idx, S[kc.idx], 'mantido', linhaArq); }
      }
      let linhaLimpa = '';
      for (let c = 0; c < nc; c++) linhaLimpa += (metas[c].tipo === 'numero' || metas[c].tipo === 'data' ? (Number.isFinite(X[c]) ? X[c] : '') : S[c]) + '\u0001';
      const h = hash53(linhaLimpa);
      if (hashesLimpos.has(h)) {
        dupLimpas++; f |= BIT.U1; marcar('U1', null, 'linha repetida', op.duplicatas === 'remover' ? 'removida' : 'sinalizada', linhaArq);
        if (op.duplicatas === 'remover') { removidas++; for (const r of REGRAS) if (f & BIT[r.id]) contRegra[r.id]++; return; }
      } else hashesLimpos.add(h);

      for (const r of REGRAS) if (f & BIT[r.id]) contRegra[r.id]++;
      flags[i] = f;
      for (let c = 0; c < nc; c++) {
        const m = metas[c], a = armaz[c];
        if (m.tipo === 'numero' || m.tipo === 'data') {
          if (Number.isFinite(X[c])) a.v[i] = X[c]; else faltDepois[c]++;
        } else if (a) {
          const s = S[c];
          if (s === '') { faltDepois[c]++; continue; }
          let cod = a.mapa.get(s);
          if (cod === undefined) {
            if (a.rotulos.length < LIMITE_DICIONARIO) { cod = a.rotulos.length; a.mapa.set(s, cod); a.rotulos.push(s); }
            else { a.cheio = true; cod = a.mapa.get('(outros)'); if (cod === undefined) { cod = a.rotulos.length; a.mapa.set('(outros)', cod); a.rotulos.push('(outros)'); } }
          }
          a.v[i] = cod;
        } else if (m.tipo === 'texto' && S[c] === '') faltDepois[c]++;
        else if (m.tipo === 'vazia') faltDepois[c]++;
      }
      if (exportar) {
        let l = '';
        for (const m of colsExport) {
          const c = m.idx;
          let s;
          if (m.tipo === 'numero') s = Number.isFinite(X[c]) ? String(Math.round(X[c] * 1e8) / 1e8).replace('.', ',') : '';
          else if (m.tipo === 'data') s = Number.isFinite(X[c]) ? isoDia(X[c]) : '';
          else s = S[c];
          l += csvCampo(s, ';') + ';';
        }
        l += REGRAS.filter((r) => f & BIT[r.id]).map((r) => r.id).join(',') + '\n';
        buf.push(l);
        if (buf.length >= 20000) { partes.push(buf.join('')); buf.length = 0; }
      }
      i++;
    }

    const p2 = criarParser(fmtArq.sep, leitura2);
    await lerArquivo(blob, fmtArq.encoding, (t) => p2.push(t), (p) => progresso('Etapa 2 de 2: tratamento e indicadores', p));
    p2.end();
    if (exportar && buf.length) partes.push(buf.join(''));
    const n = i;
    progresso('Calculando perfis e descobertas', 1);

    const ctx = { metas, armaz, flags, n, est, formulas, deps, chaves };
    const perfis = metas.map((m, c) => perfilColuna(ctx, c, faltDepois[c], extremosCol[c]));

    /* ---- métricas de qualidade ---- */
    const colsValidas = metas.filter((m) => m.tipo !== 'vazia');
    const celulas = linhas1 * Math.max(1, colsValidas.length);
    let faltAntes = 0, marcadores = 0, invalidos = 0, implaus = 0, espacos = 0, varCel = 0;
    colsValidas.forEach((m) => {
      const e = est[m.idx];
      faltAntes += e.vazios + e.marcadores; marcadores += e.marcadores; invalidos += e.invalidos; implaus += e.implausiveis;
      espacos += e.espacos; varCel += variacao[m.idx].celulas;
    });
    let faltDep = 0; colsValidas.forEach((m) => { faltDep += faltDepois[m.idx]; });
    const celulasDepois = Math.max(1, n * Math.max(1, colsValidas.length));
    const divergentes = deps.reduce((s, d) => s + d.divergentes, 0);
    const violacoes = formulas.reduce((s, f) => s + f.violacoes, 0);
    const recuperaveis = formulas.reduce((s, f) => s + f.recuperaveisAntes, 0);
    const recuperados = formulas.reduce((s, f) => s + f.recuperados, 0);
    const chavesRep = chaves.filter((c) => c.ehChave).reduce((s, c) => s + (regraCol.U2.get(c.idx) || 0), 0);
    const extremos = extremosCol.reduce((s, x) => s + x, 0);
    const negativos = negCol.reduce((s, x) => s + x, 0);
    const limitar = (x) => Math.max(0, Math.min(100, x));
    const linhasP1 = contRegra.P1, linhasP3 = contRegra.P3, linhasC1 = contRegra.C1, linhasI1 = contRegra.I1;
    const antes = {
      completude: limitar(100 * (1 - faltAntes / celulas)),
      validade: limitar(100 * (1 - (invalidos + implaus) / celulas)),
      unicidade: limitar(100 * (1 - (dupLimpas + chavesRep) / linhas1)),
      consistencia: limitar(100 * (1 - Math.min(linhas1, (op.unificarGrafias ? linhasP3 : varCel) + linhasP1 * 0.25 + (op.corrigirDescricoes ? linhasC1 : divergentes) + linhasI1 + malformadas) / linhas1)),
    };
    const depois = {
      completude: limitar(100 * (1 - faltDep / celulasDepois)),
      validade: limitar(100 * (1 - implaus / celulasDepois)),
      unicidade: limitar(100 * (1 - ((op.duplicatas === 'remover' ? 0 : dupLimpas) + chavesRep) / Math.max(1, n))),
      consistencia: limitar(100 * (1 - Math.min(n, (op.unificarGrafias ? 0 : varCel) + (op.corrigirDescricoes ? 0 : divergentes) + violacoes) / Math.max(1, n))),
    };
    const pesos = { completude: 0.3, validade: 0.25, unicidade: 0.2, consistencia: 0.25 };
    const geral = (q) => Object.keys(pesos).reduce((s, d) => s + q[d] * pesos[d], 0);
    antes.geral = geral(antes); depois.geral = geral(depois);
    const veredito = depois.geral >= 90 ? { nivel: 'bom', texto: 'Pronta para análise' } : depois.geral >= 75
      ? { nivel: 'medio', texto: 'Utilizável com ressalvas' } : { nivel: 'ruim', texto: 'Precisa de tratamento na origem antes de apoiar decisões' };

    const problemas = [
      { id: 'vazios', nome: 'Células vazias', antes: faltAntes - marcadores, depois: faltDep, nota: 'Depois do tratamento, inclui os vazios disfarçados e os valores inválidos convertidos em vazio.' },
      { id: 'marcadores', nome: 'Vazios disfarçados (NULL, N/A, -)', antes: marcadores, depois: 0 },
      { id: 'espacos', nome: 'Textos com espaços extras', antes: espacos, depois: 0 },
      { id: 'grafias', nome: 'Células com grafia diferente do mesmo valor', antes: varCel, depois: op.unificarGrafias ? 0 : varCel },
      { id: 'invalidos', nome: 'Valores incompatíveis com o tipo da coluna', antes: invalidos, depois: 0 },
      { id: 'implausiveis', nome: 'Datas implausíveis', antes: implaus, depois: implaus },
      { id: 'descricoes', nome: 'Descrições divergentes para o mesmo código', antes: divergentes, depois: op.corrigirDescricoes ? 0 : divergentes },
      { id: 'formula', nome: 'Registros em que a relação aritmética não confere', antes: violacoes, depois: violacoes },
      { id: 'recuperaveis', nome: 'Valores ausentes que podem ser calculados', antes: recuperaveis, depois: recuperaveis - recuperados },
      { id: 'duplicadas', nome: 'Linhas duplicadas', antes: dupBrutas, depois: op.duplicatas === 'remover' ? 0 : dupLimpas, nota: 'Depois da padronização, linhas que diferiam só na escrita também passam a ser reconhecidas como duplicadas.' },
      { id: 'chaves', nome: 'Identificadores repetidos', antes: chavesRep, depois: chavesRep },
      { id: 'extremos', nome: 'Valores extremos', antes: extremos, depois: extremos },
      { id: 'negativos', nome: 'Negativos em coluna quase sempre positiva', antes: negativos, depois: negativos },
      { id: 'estrutura', nome: 'Linhas mal formadas', antes: malformadas, depois: 0 },
    ];

    const colunasVazias = metas.filter((m) => est[m.idx].preenchidos === 0).map((m) => m.nome);
    const colunasConstantes = perfis.filter((p) => p.distintos === 1 && p.preenchidos > 0).map((p) => p.nome);
    let sinalizadas = 0, corrigidas = 0;
    const MASK_CORR = BIT.P2 | BIT.P3 | BIT.V1 | BIT.C1 | BIT.C2 | BIT.E1;
    for (let r = 0; r < n; r++) { if (flags[r] & MASCARA_SINAL) sinalizadas++; if (flags[r] & MASK_CORR) corrigidas++; }

    const colunas = metas.map((m, c) => Object.assign({
      nome: m.nome, tipo: m.tipo, motivoTipo: m.motivoTipo, formatoNumero: m.formatoNumero, formatoData: m.formatoData,
      vaziosAntes: est[c].vazios, marcadores: est[c].marcadores, espacos: est[c].espacos, invalidos: est[c].invalidos,
      exInvalidos: est[c].exInvalidos, variacao: variacao[c], extremos: extremosCol[c], negativosRaros: negCol[c],
      cercas: est[c].cercas || null, chave: chaves.find((x) => x.idx === c) || null,
    }, perfis[c]));

    ctx.medidas = escolherMedidas(ctx, colunas);
    ctx.dimensoes = escolherDimensoes(ctx, colunas);
    const resumo = {
      produto: 'Datalume',
      arquivo: { nome: nomeArquivo || 'arquivo.csv', bytes: blob.size, encoding: fmtArq.encoding, separador: fmtArq.sep, semCabecalho: cab.semCabecalho, avisos: cab.avisos },
      linhasLidas: linhas1, linhasFinais: n, removidas, nColunas: nc, colunas,
      tipos: contarTipos(metas), opcoes: op,
      regras: REGRAS.map((r) => ({ ...r, registros: contRegra[r.id], pct: contRegra[r.id] / linhas1,
        colunas: [...regraCol[r.id].entries()].map(([c, q]) => ({ coluna: typeof c === 'number' ? metas[c].nome : c, registros: q })).sort((a, b) => b.registros - a.registros) })),
      exemplos,
      relacoes: {
        formulas: formulas.map((f) => ({ a: f.a, b: f.b, c: f.c, taxaAmostra: f.taxa, violacoes: f.violacoes, recuperados: f.recuperados, recuperaveis: f.recuperaveisAntes })),
        dependencias: deps.map((d) => ({ a: d.a, b: d.b, purezaAmostra: d.pureza, divergentes: d.divergentes, ambiguos: d.ambiguos, corrigidos: d.corrigidos, preenchidos: d.preenchidos })),
        chaves: chaves.map((c) => ({ coluna: c.coluna, unicidade: c.unicidade, repetidos: c.repetidos, ehChave: c.ehChave })),
      },
      qualidade: { antes, depois, pesos, veredito },
      problemas, colunasVazias, colunasConstantes,
      sinalizadas, corrigidas,
      medidas: ctx.medidas.map((c) => metas[c].nome), dimensoes: ctx.dimensoes.map((c) => metas[c].nome),
    };
    resumo.descobertas = descobertas(ctx, resumo);
    resumo.segundos = (Date.now() - t0) / 1000;
    return { ctx, resumo, partes: exportar ? partes : null };
  }

  function contarTipos(metas) {
    const t = {};
    metas.forEach((m) => { t[m.tipo] = (t[m.tipo] || 0) + 1; });
    return t;
  }

  /* ============ perfis ============ */
  function valoresFinitos(arr, n) {
    let q = 0;
    for (let r = 0; r < n; r++) if (arr[r] === arr[r]) q++;
    const out = new Float64Array(q); let j = 0;
    for (let r = 0; r < n; r++) { const x = arr[r]; if (x === x) out[j++] = x; }
    return out;
  }
  function histograma(ord, lo, hi, nbMax = 40) {
    const n = ord.length;
    if (!n) return null;
    if (!(hi > lo)) { lo = ord[0]; hi = ord[n - 1]; }
    if (!(hi > lo)) return { bordas: [lo, lo + 1], contagens: [n], abaixo: 0, acima: 0 };
    const iqr = quantil(ord, 0.75) - quantil(ord, 0.25);
    let nb = iqr > 0 ? Math.ceil((hi - lo) / (2 * iqr / Math.cbrt(n))) : 20;
    nb = Math.max(10, Math.min(nbMax, nb));
    const larg = (hi - lo) / nb;
    const cont = new Array(nb).fill(0); let abaixo = 0, acima = 0;
    for (let r = 0; r < n; r++) {
      const x = ord[r];
      if (x < lo) abaixo++; else if (x > hi) acima++;
      else cont[Math.min(nb - 1, Math.floor((x - lo) / larg))]++;
    }
    const bordas = []; for (let b = 0; b <= nb; b++) bordas.push(lo + b * larg);
    return { bordas, contagens: cont, abaixo, acima };
  }

  function perfilColuna(ctx, c, faltantes, extremos) {
    const m = ctx.metas[c], a = ctx.armaz[c], n = ctx.n, e = ctx.est[c];
    const p = { nome: m.nome, tipo: m.tipo, faltantes, preenchidos: n - faltantes, preenchimento: n ? (n - faltantes) / n : 0 };
    if (m.tipo === 'numero') {
      const v = valoresFinitos(a.v, n).sort();
      const q = v.length;
      p.distintos = null;
      if (!q) return p;
      let soma = 0; for (let r = 0; r < q; r++) soma += v[r];
      const media = soma / q;
      let s2 = 0, s3 = 0, neg = 0, zeros = 0, inteiros = 0, distintos = 1;
      for (let r = 0; r < q; r++) {
        const d = v[r] - media; s2 += d * d; s3 += d * d * d;
        if (v[r] < 0) neg++; else if (v[r] === 0) zeros++;
        if (Number.isInteger(v[r])) inteiros++;
        if (r && v[r] !== v[r - 1]) distintos++;
      }
      const dp = Math.sqrt(s2 / q);
      Object.assign(p, {
        n: q, soma, media, desvio: dp, cv: media ? dp / Math.abs(media) : null, assimetria: dp ? (s3 / q) / (dp * dp * dp) : 0,
        min: v[0], p05: quantil(v, 0.05), q1: quantil(v, 0.25), mediana: quantil(v, 0.5), q3: quantil(v, 0.75), p95: quantil(v, 0.95), max: v[q - 1],
        negativos: neg, zeros, inteiros: inteiros === q, distintos, extremos,
        histograma: histograma(v, quantil(v, 0.005), quantil(v, 0.995)),
      });
      return p;
    }
    if (m.tipo === 'data') {
      const meses = new Map(), semana = new Array(7).fill(0);
      let min = Infinity, max = -Infinity, q = 0;
      const dias = new Set();
      for (let r = 0; r < n; r++) {
        const d = a.v[r];
        if (d === NULO_DATA) continue;
        if (d < DIA_MIN || d > HOJE + 366) continue;
        q++;
        if (d < min) min = d; if (d > max) max = d;
        const mk = balde(d, 'mes'); meses.set(mk, (meses.get(mk) || 0) + 1);
        semana[((d % 7) + 11) % 7]++;
        if (dias.size < 200000) dias.add(d);
      }
      const ks = [...meses.keys()].sort((x, y) => x - y);
      Object.assign(p, {
        n: q, min: q ? isoDia(min) : null, max: q ? isoDia(max) : null, diaMin: min, diaMax: max, diasDistintos: dias.size,
        periodoDias: q ? max - min + 1 : 0, distintos: dias.size, implausiveis: e.implausiveis,
        porMes: ks.map((x) => ({ rotulo: rotuloBalde(x, 'mes'), chave: x, linhas: meses.get(x) })),
        porDiaSemana: ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'].map((r, j) => ({ rotulo: r, linhas: semana[j] })),
      });
      return p;
    }
    if (a) {
      const cont = new Float64Array(a.rotulos.length);
      for (let r = 0; r < n; r++) cont[a.v[r]]++;
      const lista = [];
      for (let j = 1; j < cont.length; j++) if (cont[j]) lista.push([j, cont[j]]);
      lista.sort((x, y) => y[1] - x[1]);
      const total = n - cont[0];
      const top = lista.slice(0, 15).map(([j, q]) => ({ valor: a.rotulos[j], linhas: q, pct: total ? q / total : 0 }));
      const outros = lista.slice(15).reduce((s, x) => s + x[1], 0);
      Object.assign(p, {
        distintos: lista.length, top, outros, cheio: a.cheio, unicidade: total ? lista.length / total : 0,
        participacaoTopo: lista.length && total ? lista[0][1] / total : 0, mediaPorValor: lista.length ? total / lista.length : 0,
      });
      return p;
    }
    if (m.tipo === 'texto') Object.assign(p, { distintos: null, comprimentoMedio: e.preenchidos ? e.compSoma / e.preenchidos : 0, comprimentoMax: e.compMax });
    if (m.tipo === 'vazia') p.distintos = 0;
    return p;
  }

  /* ============ escolha de medidas e dimensões ============ */
  const RE_VALOR = /(valor|total|preco|preço|custo|receita|venda|faturamento|montante|amount|price|cost|revenue|sales|saldo|gasto|despesa|lucro|margem)/i;
  const RE_UNITARIO = /(medio|médio|media|média|unit|unitario|unitário|preco|preço|price|taxa|rate|pct|percent|perc|indice|índice|ratio|nota|score|avaliacao|avaliação|idade|age)/i;
  const RE_QTD = /(qtd|qtde|quant|volume|peso|unidades|qty|horas|tempo|duracao|duração)/i;
  const RE_DIM = /(nome|nm_|ds_|desc|categoria|tipo|setor|regiao|região|estado|uf|cidade|produto|cliente|status|canal|grupo|segmento|departamento|area|área|unidade|especie|espécie|marca|fornecedor|vendedor|loja|filial|local)/i;

  function escolherMedidas(ctx, colunas) {
    const forms = ctx.formulas;
    return colunas.map((p, c) => ({ p, c })).filter(({ p }) => p.tipo === 'numero' && p.n > 0 && p.max !== p.min)
      .map(({ p, c }) => {
        let s = p.preenchimento;
        if (RE_VALOR.test(p.nome)) s += 3;
        if (RE_QTD.test(p.nome)) s += 1.5;
        if (forms.some((f) => f.ic === c)) s += 2;
        if (RE_UNITARIO.test(p.nome)) s -= 2.5;
        if (p.inteiros && p.distintos < 10) s -= 2;
        return { c, s };
      }).sort((a, b) => b.s - a.s).slice(0, 3).map((x) => x.c);
  }
  function escolherDimensoes(ctx, colunas) {
    const chaves = new Set(ctx.chaves.filter((k) => k.ehChave).map((k) => k.idx));
    const descritas = new Set(ctx.deps.map((d) => d.ia));
    return colunas.map((p, c) => ({ p, c })).filter(({ p, c }) =>
      (p.tipo === 'categoria' || p.tipo === 'codigo' || p.tipo === 'booleano') && p.distintos >= 2 && p.distintos <= 5000 && !chaves.has(c) && !descritas.has(c) && p.unicidade < 0.5)
      .map(({ p, c }) => {
        let s = p.preenchimento;
        if (p.tipo === 'categoria') s += 1;
        if (RE_DIM.test(p.nome)) s += 1.5;
        if (p.distintos > 200) s -= 0.5;
        if (p.tipo === 'booleano') s -= 0.5;
        return { c, s };
      }).sort((a, b) => b.s - a.s).slice(0, 6).map((x) => x.c);
  }

  /* ============ agregações ============ */
  function agregarCategoria(ctx, dim, medida, mascara) {
    const a = ctx.armaz[dim], n = ctx.n;
    const tam = a.rotulos.length;
    const soma = new Float64Array(tam), cont = new Float64Array(tam), validos = new Float64Array(tam);
    const mv = medida === null ? null : ctx.armaz[medida].v;
    for (let r = 0; r < n; r++) {
      if (mascara && !mascara[r]) continue;
      const k = a.v[r];
      cont[k]++;
      if (mv) { const x = mv[r]; if (x === x) { soma[k] += x; validos[k]++; } }
    }
    return { soma, cont, validos, rotulos: a.rotulos };
  }
  function serieTempo(ctx, colData, medida, grao, mascara) {
    const a = ctx.armaz[colData].v, n = ctx.n, mv = medida === null ? null : ctx.armaz[medida].v;
    const mapa = new Map();
    for (let r = 0; r < n; r++) {
      if (mascara && !mascara[r]) continue;
      const d = a[r];
      if (d === NULO_DATA || d < DIA_MIN || d > HOJE + 366) continue;
      const kk = balde(d, grao);
      let g = mapa.get(kk); if (!g) { g = [0, 0, 0]; mapa.set(kk, g); }
      g[0]++;
      if (mv) { const x = mv[r]; if (x === x) { g[1] += x; g[2]++; } }
    }
    return [...mapa.keys()].sort((x, y) => x - y).map((kk) => ({ chave: kk, rotulo: rotuloBalde(kk, grao), linhas: mapa.get(kk)[0], soma: mapa.get(kk)[1], validos: mapa.get(kk)[2] }));
  }
  function regressao(ys) {
    const n = ys.length; let sx = 0, sy = 0, sxy = 0, sxx = 0, syy = 0;
    for (let x = 0; x < n; x++) { const y = ys[x]; sx += x; sy += y; sxy += x * y; sxx += x * x; syy += y * y; }
    const den = n * sxx - sx * sx;
    const b = den ? (n * sxy - sx * sy) / den : 0;
    const a = (sy - b * sx) / n;
    const vy = n * syy - sy * sy;
    const r2 = den && vy ? Math.pow(n * sxy - sx * sy, 2) / (den * vy) : 0;
    return { a, b, r2, media: sy / n };
  }
  function pearson(xa, ya, n, passo) {
    let q = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let r = 0; r < n; r += passo) {
      const x = xa[r], y = ya[r];
      if (x !== x || y !== y) continue;
      q++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    }
    if (q < 30) return null;
    const den = Math.sqrt((q * sxx - sx * sx) * (q * syy - sy * sy));
    return den ? { r: (q * sxy - sx * sy) / den, n: q } : null;
  }
  function amostraDispersao(ctx, cx, cy, mascara, max = 4000) {
    const xa = ctx.armaz[cx].v, ya = ctx.armaz[cy].v, n = ctx.n;
    const idx = [];
    for (let r = 0; r < n; r++) {
      if (mascara && !mascara[r]) continue;
      if (xa[r] !== xa[r] || ya[r] !== ya[r]) continue;
      if (idx.length < max) idx.push(r);
      else { const j = Math.floor(Math.random() * (r + 1)); if (j < max) idx[j] = r; }
    }
    return { x: idx.map((r) => xa[r]), y: idx.map((r) => ya[r]) };
  }

  function colunaData(ctx) {
    let melhor = null, mq = 0;
    ctx.metas.forEach((m, c) => {
      if (m.tipo !== 'data') return;
      let q = 0; const v = ctx.armaz[c].v;
      for (let r = 0; r < ctx.n; r += 7) if (v[r] !== NULO_DATA) q++;
      if (q > mq) { mq = q; melhor = c; }
    });
    return melhor;
  }

  /* ============ descobertas automáticas ============ */
  function descobertas(ctx, resumo) {
    const out = [];
    const nome = (c) => ctx.metas[c].nome;
    const add = (o) => out.push(Object.assign({ relevancia: 0.5, nivel: 'fato' }, o));
    const q = resumo.qualidade;
    const prob = Object.fromEntries(resumo.problemas.map((p) => [p.id, p]));
    const L = resumo.linhasLidas;

    // ---- qualidade ----
    add({ tipo: 'qualidade', nivel: q.veredito.nivel === 'bom' ? 'fato' : 'atencao', relevancia: 1,
      titulo: `Índice de qualidade: ${fmt(q.antes.geral, 0)} → ${fmt(q.depois.geral, 0)} de 100`,
      texto: `A base foi avaliada em completude, validade, unicidade e consistência. Depois do tratamento, o resultado é: ${q.veredito.texto.toLowerCase()}.`,
      porque: 'Esse índice resume o quanto dá para confiar nos números antes de tirar qualquer conclusão.',
      acao: q.depois.geral < 90 ? 'Comece pelos problemas com mais registros afetados, na aba Diagnóstico.' : 'Os dados tratados são confiáveis para as análises a seguir. Valide apenas os registros sinalizados.',
      grafico: { tipo: 'qualidade', antes: q.antes, depois: q.depois } });
    if (prob.marcadores.antes > 0) add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.6 + Math.min(0.3, prob.marcadores.antes / L),
      titulo: `${fmt(prob.marcadores.antes, 0)} células pareciam preenchidas, mas estavam vazias`,
      texto: 'Textos como "NULL", "N/A" ou "-" foram encontrados no lugar de valores reais e convertidos em vazio.',
      porque: 'Sem esse tratamento, esses textos seriam contados como categorias válidas e mascarariam a falta de informação.',
      acao: 'Ajuste o sistema de origem para gravar campo vazio em vez de texto de preenchimento.' });
    const colsFalta = resumo.colunas.filter((c) => c.tipo !== 'vazia' && c.preenchimento < 0.9).sort((a, b) => a.preenchimento - b.preenchimento);
    if (colsFalta.length) add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.55,
      titulo: `${colsFalta.length} coluna(s) com menos de 90% de preenchimento`,
      texto: `Menor preenchimento: ${colsFalta.slice(0, 4).map((c) => `${c.nome} (${pct(c.preenchimento)})`).join(', ')}.`,
      porque: 'Análises que dependem dessas colunas consideram só parte dos registros.',
      acao: 'Verifique se o vazio é esperado (campo opcional) ou se é falha de captura.',
      grafico: { tipo: 'barras', horizontal: true, rotulos: colsFalta.slice(0, 12).map((c) => c.nome), valores: colsFalta.slice(0, 12).map((c) => c.preenchimento * 100), formato: '%', titulo: 'Preenchimento (%)' } });
    if (prob.invalidos.antes > 0) {
      const cols = resumo.colunas.filter((c) => c.invalidos > 0).sort((a, b) => b.invalidos - a.invalidos);
      add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.65,
        titulo: `${fmt(prob.invalidos.antes, 0)} valores não combinavam com o tipo da coluna`,
        texto: `Principalmente em ${cols.slice(0, 3).map((c) => `${c.nome} (ex.: ${c.exInvalidos.slice(0, 2).map((x) => `"${x}"`).join(', ')})`).join('; ')}.`,
        porque: 'Um texto numa coluna de números ou de datas impede somas, médias e séries no tempo.',
        acao: 'Os valores viraram vazio e o original ficou na auditoria. Valide o formato na origem.' });
    }
    if (prob.grafias.antes > 0) {
      const cols = resumo.colunas.filter((c) => c.variacao && c.variacao.celulas > 0).sort((a, b) => b.variacao.celulas - a.variacao.celulas);
      const ex = cols[0].variacao.exemplos[0] || [];
      add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.6,
        titulo: `${fmt(prob.grafias.antes, 0)} células com o mesmo valor escrito de formas diferentes`,
        texto: `Exemplo em ${cols[0].nome}: ${ex.map((x) => `"${x}"`).join(', ')}. Colunas afetadas: ${cols.slice(0, 5).map((c) => c.nome).join(', ')}.`,
        porque: 'Sem unificar, um mesmo grupo aparece dividido em várias linhas nos rankings e totais.',
        acao: 'Padronize listas de opções no sistema de origem para evitar texto livre.' });
    }
    for (const d of resumo.relacoes.dependencias) if (d.divergentes > 0 || d.ambiguos > 0) add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.55,
      titulo: `Mesmo código de "${d.a}" com descrições diferentes em "${d.b}"`,
      texto: `${fmt(d.divergentes, 0)} registros tinham uma descrição diferente da predominante do código${d.ambiguos ? `, e ${fmt(d.ambiguos, 0)} códigos têm duas descrições usadas em paralelo (não foram unificados)` : ''}.`,
      porque: 'O cadastro deveria ter uma única descrição por código. Divergências indicam texto digitado à mão ou cadastro desatualizado.',
      acao: d.ambiguos ? 'Revise no cadastro os códigos com duas descrições em uso.' : 'Use sempre o código como referência nas análises.' });
    for (const f of resumo.relacoes.formulas) add({ tipo: 'qualidade', nivel: f.violacoes ? 'atencao' : 'fato', relevancia: f.violacoes ? 0.75 : 0.45,
      titulo: `Relação detectada: ${f.a} × ${f.b} = ${f.c}`,
      texto: `A relação vale em ${pct(f.taxaAmostra)} da amostra. Na base completa, ${fmt(f.violacoes, 0)} registros não conferem${f.recuperados ? ` e ${fmt(f.recuperados, 0)} valores ausentes foram calculados` : ''}.`,
      porque: 'Quando a conta não fecha, pelo menos um dos três valores está errado. Isso afeta diretamente totais e médias.',
      acao: f.violacoes ? 'Os registros foram mantidos e sinalizados. Valide uma amostra deles na origem.' : 'Nenhuma ação necessária.' });
    if (prob.duplicadas.depois > 0 || prob.duplicadas.antes > 0) add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.6,
      titulo: `${fmt(Math.max(prob.duplicadas.antes, resumo.regras.find((r) => r.id === 'U1').registros), 0)} linhas duplicadas`,
      texto: resumo.opcoes.duplicatas === 'remover' ? `${fmt(resumo.removidas, 0)} linhas repetidas foram removidas.` : 'As linhas repetidas foram mantidas e sinalizadas. Você pode excluí-las na exploração.',
      porque: 'Linhas repetidas inflam contagens e somas.',
      acao: 'Confirme se são lançamentos em dobro ou registros legítimos repetidos.' });
    const ext = resumo.colunas.filter((c) => c.extremos > 0).sort((a, b) => b.extremos - a.extremos);
    if (ext.length) {
      const c0 = ext[0];
      add({ tipo: 'qualidade', nivel: 'atencao', relevancia: 0.5,
        titulo: `Valores extremos em ${ext.length} coluna(s) numérica(s)`,
        texto: `${ext.slice(0, 3).map((c) => `${c.nome}: ${fmt(c.extremos, 0)}`).join('; ')}. Em ${c0.nome}, a faixa típica vai até ${fmt(c0.cercas ? c0.cercas[1] : c0.p95)}, mas o máximo é ${fmt(c0.max)}.`,
        porque: 'Poucos valores extremos podem distorcer médias e totais.',
        acao: 'Compare análises com e sem os registros sinalizados (opção na aba Exploração).',
        grafico: c0.histograma ? { tipo: 'histograma', coluna: c0.nome, ...c0.histograma } : null });
    }
    if (resumo.colunasVazias.length || resumo.colunasConstantes.length) add({ tipo: 'qualidade', nivel: 'fato', relevancia: 0.35,
      titulo: 'Colunas sem informação útil para análise',
      texto: [resumo.colunasVazias.length ? `Vazias: ${resumo.colunasVazias.join(', ')}.` : '', resumo.colunasConstantes.length ? `Com um único valor: ${resumo.colunasConstantes.join(', ')}.` : ''].join(' '),
      porque: 'Elas não diferenciam registros e podem ser deixadas de fora de relatórios.',
      acao: 'Verifique se deveriam estar preenchidas.' });

    // ---- tempo ----
    const cd = colunaData(ctx);
    const med = ctx.medidas[0] ?? null;
    if (cd !== null) {
      let serie = serieTempo(ctx, cd, med, 'mes');
      const perf = resumo.colunas[cd];
      if (serie.length >= 3) {
        const parciais = [];
        const ini = new Date(perf.diaMin * DIA), fim = new Date(perf.diaMax * DIA);
        if (ini.getUTCDate() > 3) parciais.push(serie[0].rotulo);
        const ultimoDiaMes = new Date(Date.UTC(fim.getUTCFullYear(), fim.getUTCMonth() + 1, 0)).getUTCDate();
        if (fim.getUTCDate() < ultimoDiaMes - 3) parciais.push(serie[serie.length - 1].rotulo);
        const completa = serie.filter((s) => !parciais.includes(s.rotulo));
        const alvo = med === null ? 'linhas' : 'soma';
        const nomeMed = med === null ? 'quantidade de registros' : `soma de ${nome(med)}`;
        if (completa.length >= 4) {
          const ys = completa.map((s) => s[alvo]);
          const rg = regressao(ys);
          const varMes = rg.media ? rg.b / rg.media : 0;
          const dp = Math.sqrt(ys.reduce((s, y) => s + (y - rg.media) ** 2, 0) / ys.length);
          const cv = rg.media ? dp / Math.abs(rg.media) : 0;
          const tendencia = Math.abs(varMes) >= 0.01 && rg.r2 >= 0.3;
          const g = { tipo: 'linha', rotulos: serie.map((s) => s.rotulo), valores: serie.map((s) => s[alvo]), parciais,
            tendencia: completa.map((s, x) => ({ rotulo: s.rotulo, valor: rg.a + rg.b * x })), titulo: nomeMed };
          if (tendencia) add({ tipo: 'tendencia', nivel: 'fato', relevancia: 0.85,
            titulo: `${varMes > 0 ? 'Crescimento' : 'Queda'} de cerca de ${pct(Math.abs(varMes))} ao mês em ${nomeMed}`,
            texto: `Considerando ${completa.length} meses completos de ${nome(cd)}, a linha de tendência explica ${pct(rg.r2, 0)} da variação mensal.`,
            porque: 'Uma tendência consistente muda planejamento, metas e capacidade.',
            acao: 'Investigue o que mudou no período (preço, volume, novos grupos) e se a tendência deve continuar.', grafico: g });
          else add({ tipo: 'tendencia', nivel: 'fato', relevancia: 0.7,
            titulo: `${nomeMed.charAt(0).toUpperCase() + nomeMed.slice(1)} ${cv < 0.1 ? 'estável' : 'oscila'} ao longo do tempo`,
            texto: `Em ${completa.length} meses completos, o valor mensal varia em média ${pct(cv)} em torno de ${fmtCompacto(rg.media)} (coeficiente de variação), sem tendência clara.`,
            porque: cv < 0.1 ? 'Um comportamento estável permite usar médias recentes para planejar.' : 'Oscilações grandes pedem atenção a sazonalidade e a eventos pontuais.',
            acao: cv < 0.1 ? 'Use média móvel dos últimos meses como referência de planejamento.' : 'Olhe os meses de pico na aba Exploração para entender as causas.', grafico: g });
          const z = ys.map((y) => (dp ? (y - rg.media) / dp : 0));
          const zi = z.reduce((b, v, j) => (Math.abs(v) > Math.abs(z[b]) ? j : b), 0);
          if (Math.abs(z[zi]) >= 2) add({ tipo: 'tendencia', nivel: 'atencao', relevancia: 0.6,
            titulo: `Mês atípico: ${completa[zi].rotulo}`,
            texto: `${nomeMed} ficou ${fmt(Math.abs(z[zi]), 1)} desvios-padrão ${z[zi] > 0 ? 'acima' : 'abaixo'} da média mensal (${fmtCompacto(ys[zi])} contra ${fmtCompacto(rg.media)}).`,
            porque: 'Picos e vales isolados costumam ter uma causa específica: evento, falha de carga ou mudança de processo.',
            acao: `Filtre ${completa[zi].rotulo} na exploração para ver o que puxou o resultado.` });
        }
        if (parciais.length) add({ tipo: 'tendencia', nivel: 'fato', relevancia: 0.3,
          titulo: 'Meses incompletos nas pontas do período',
          texto: parciais.length > 1 ? `${parciais.join(' e ')} não têm todos os dias com registros e foram desconsiderados no cálculo de tendência.` : `${parciais[0]} não tem todos os dias com registros e foi desconsiderado no cálculo de tendência.`,
          porque: 'Comparar um mês parcial com meses completos dá a falsa impressão de queda.', acao: 'Ao comparar períodos, use apenas meses completos.' });
      }
    }

    // ---- concentração ----
    const medsConc = [med, null].filter((x, j, arr) => arr.indexOf(x) === j);
    const conc = [];
    for (const dm of ctx.dimensoes) for (const mm of medsConc) {
      const ag = agregarCategoria(ctx, dm, mm, null);
      const vals = [];
      for (let j = 1; j < ag.rotulos.length; j++) { const v = mm === null ? ag.cont[j] : ag.soma[j]; if (v > 0) vals.push([ag.rotulos[j], v]); }
      if (vals.length < 10) continue;
      vals.sort((x, y) => y[1] - x[1]);
      const tot = vals.reduce((s, x) => s + x[1], 0);
      const n20 = Math.max(1, Math.round(vals.length * 0.2));
      const s20 = vals.slice(0, n20).reduce((s, x) => s + x[1], 0) / tot;
      const s1 = vals[0][1] / tot;
      conc.push({ dm, mm, vals, tot, n20, s20, s1, forca: Math.abs(s20 - 0.2) + (mm !== null ? 0.05 : 0) });
    }
    conc.sort((a, b) => b.forca - a.forca);
    const vistos = new Set();
    for (const cc of conc) {
      if (vistos.has(cc.dm) || vistos.size >= 3) continue;
      vistos.add(cc.dm);
      const medNome = cc.mm === null ? 'dos registros' : `de ${nome(cc.mm)}`;
      let acc = 0;
      const top = cc.vals.slice(0, 15);
      const g = { tipo: 'pareto', rotulos: top.map((x) => x[0]), valores: top.map((x) => x[1]), acumulado: top.map((x) => { acc += x[1]; return (acc / cc.tot) * 100; }), titulo: cc.mm === null ? 'Registros' : nome(cc.mm) };
      if (cc.s20 >= 0.6) add({ tipo: 'concentracao', nivel: 'fato', relevancia: 0.8,
        titulo: `${pct(cc.s20, 0)} ${medNome} se concentram em ${pct(cc.n20 / cc.vals.length, 0)} dos valores de ${nome(cc.dm)}`,
        texto: `São ${fmt(cc.n20, 0)} de ${fmt(cc.vals.length, 0)} valores de ${nome(cc.dm)}. O maior, "${cc.vals[0][0]}", sozinho responde por ${pct(cc.s1)}.`,
        porque: 'Alta concentração indica onde está o maior impacto: poucos itens explicam a maior parte do resultado.',
        acao: `Priorize o acompanhamento dos principais valores de ${nome(cc.dm)} (curva ABC).`, grafico: g });
      else if (cc.s20 <= 0.35) add({ tipo: 'concentracao', nivel: 'fato', relevancia: 0.6,
        titulo: `${nome(cc.dm)}: distribuição pulverizada ${medNome}`,
        texto: `Os 20% maiores valores de ${nome(cc.dm)} somam só ${pct(cc.s20, 0)} do total. O maior representa ${pct(cc.s1)}.`,
        porque: 'Sem concentração, focar em poucos itens tem efeito limitado no resultado.',
        acao: 'Combine este resultado com outro critério de prioridade, como criticidade, margem ou risco.', grafico: g });
      else add({ tipo: 'concentracao', nivel: 'fato', relevancia: 0.5,
        titulo: `${nome(cc.dm)}: concentração moderada ${medNome}`,
        texto: `Os 20% maiores valores somam ${pct(cc.s20, 0)} do total. O maior, "${cc.vals[0][0]}", tem ${pct(cc.s1)}.`,
        porque: 'Ajuda a definir quantos itens precisam de acompanhamento próximo.', acao: 'Use a curva ABC para separar os itens de maior peso.', grafico: g });
    }

    // ---- segmentos destoantes ----
    if (med !== null) {
      const pm = resumo.colunas[med];
      for (const dm of ctx.dimensoes.slice(0, 4)) {
        const ag = agregarCategoria(ctx, dm, med, null);
        const lista = [];
        for (let j = 1; j < ag.rotulos.length; j++) if (ag.validos[j] >= 30) lista.push({ v: ag.rotulos[j], media: ag.soma[j] / ag.validos[j], n: ag.validos[j] });
        if (lista.length < 3 || !pm.media) continue;
        const altos = lista.filter((x) => x.media >= 2 * pm.media).sort((a, b) => b.media - a.media);
        if (!altos.length) continue;
        const ord = lista.sort((a, b) => b.media - a.media).slice(0, 12);
        add({ tipo: 'segmento', nivel: 'fato', relevancia: 0.6,
          titulo: `Média de ${nome(med)} bem acima do geral em ${altos.length} valor(es) de ${nome(dm)}`,
          texto: `Destaque: "${altos[0].v}", com média ${fmt(altos[0].media)} contra ${fmt(pm.media)} no geral (${fmt(altos[0].media / pm.media, 1)}×, ${fmt(altos[0].n, 0)} registros).`,
          porque: 'Segmentos com média muito diferente podem ter regra de preço, perfil ou erro de cadastro próprios.',
          acao: 'Confirme se a diferença é esperada para esse segmento.',
          grafico: { tipo: 'barras', horizontal: true, rotulos: ord.map((x) => x.v), valores: ord.map((x) => x.media), referencia: pm.media, titulo: `Média de ${nome(med)}` } });
        break;
      }
    }

    // ---- correlações ----
    const nums = ctx.metas.map((m, c) => c).filter((c) => ctx.metas[c].tipo === 'numero' && resumo.colunas[c].n > 30 && resumo.colunas[c].min !== resumo.colunas[c].max).slice(0, 12);
    const passo = Math.max(1, Math.floor(ctx.n / 200000));
    const pares = [];
    for (let x = 0; x < nums.length; x++) for (let y = x + 1; y < nums.length; y++) {
      const r = pearson(ctx.armaz[nums[x]].v, ctx.armaz[nums[y]].v, ctx.n, passo);
      if (r && Math.abs(r.r) >= 0.6) pares.push({ a: nums[x], b: nums[y], r: r.r });
    }
    pares.sort((p, q2) => Math.abs(q2.r) - Math.abs(p.r));
    for (const p of pares.slice(0, 2)) {
      const daFormula = ctx.formulas.some((f) => [f.ia, f.ib, f.ic].includes(p.a) && [f.ia, f.ib, f.ic].includes(p.b));
      const sm = amostraDispersao(ctx, p.a, p.b, null, 1500);
      add({ tipo: 'relacao', nivel: daFormula ? 'fato' : 'hipotese', relevancia: daFormula ? 0.4 : 0.65,
        titulo: `${nome(p.a)} e ${nome(p.b)} andam ${p.r > 0 ? 'juntas' : 'em sentidos opostos'} (correlação ${fmt(p.r, 2)})`,
        texto: daFormula ? 'A relação é esperada, porque as duas colunas fazem parte da mesma conta detectada.' : `Quando ${nome(p.a)} sobe, ${nome(p.b)} tende a ${p.r > 0 ? 'subir' : 'cair'}.`,
        porque: 'Correlação indica associação, não causa. Ajuda a levantar hipóteses e a prever uma coluna pela outra.',
        acao: daFormula ? 'Nenhuma ação necessária.' : 'Teste se existe uma relação de causa antes de tomar decisões com base nela.',
        grafico: { tipo: 'dispersao', x: sm.x, y: sm.y, xNome: nome(p.a), yNome: nome(p.b) } });
    }

    // ---- distribuição ----
    for (const mc of ctx.medidas.slice(0, 2)) {
      const p = resumo.colunas[mc];
      if (p.mediana > 0 && p.media / p.mediana >= 1.5) add({ tipo: 'distribuicao', nivel: 'fato', relevancia: 0.55,
        titulo: `A média de ${p.nome} engana: ela é ${fmt(p.media / p.mediana, 1)}× a mediana`,
        texto: `Média ${fmt(p.media)} contra mediana ${fmt(p.mediana)}. Poucos valores altos puxam a média para cima (assimetria ${fmt(p.assimetria, 1)}).`,
        porque: 'Nesse caso, a mediana representa melhor o registro típico.', acao: 'Em relatórios, mostre a mediana ao lado da média.',
        grafico: p.histograma ? { tipo: 'histograma', coluna: p.nome, ...p.histograma } : null });
    }
    for (const dc of ctx.dimensoes) {
      const p = resumo.colunas[dc];
      if (p.participacaoTopo >= 0.6 && p.distintos >= 2) {
        add({ tipo: 'distribuicao', nivel: 'fato', relevancia: 0.4,
          titulo: `"${p.top[0].valor}" domina ${p.nome} (${pct(p.participacaoTopo, 0)} dos registros)`,
          texto: `Os outros ${fmt(p.distintos - 1, 0)} valores dividem o restante.`,
          porque: 'Comparações entre grupos podem ser enviesadas pelo grupo dominante.', acao: 'Analise o grupo dominante separado dos demais.' });
        break;
      }
    }
    out.sort((a, b) => b.relevancia - a.relevancia);
    out.forEach((o, j) => { o.id = 'D' + (j + 1); });
    return out;
  }

  /* ============ exploração sob demanda ============ */
  function explorar(ctx, prm) {
    const col = (nomeC) => (nomeC ? ctx.metas.findIndex((m) => m.nome === nomeC) : -1);
    const dim = col(prm.dimensao), med = prm.medida && prm.medida !== '__linhas' ? col(prm.medida) : null;
    const seg = col(prm.segmento);
    const n = ctx.n;
    let mascara = null;
    if (prm.excluirSinalizados || (prm.filtroColuna && prm.filtroValores && prm.filtroValores.length)) {
      mascara = new Uint8Array(n).fill(1);
      if (prm.excluirSinalizados) for (let r = 0; r < n; r++) if (ctx.flags[r] & MASCARA_SINAL) mascara[r] = 0;
      const fc = col(prm.filtroColuna);
      if (fc >= 0 && prm.filtroValores && prm.filtroValores.length) {
        const a = ctx.armaz[fc];
        const cods = new Set(prm.filtroValores.map((v) => (v === '(vazio)' ? 0 : a.mapa.get(v))).filter((x) => x !== undefined));
        for (let r = 0; r < n; r++) if (!cods.has(a.v[r])) mascara[r] = 0;
      }
    }
    let considerados = 0;
    if (mascara) for (let r = 0; r < n; r++) considerados += mascara[r]; else considerados = n;
    if (dim < 0) return { tipo: 'vazio', mensagem: 'Escolha uma coluna para analisar.' };
    const tdim = ctx.metas[dim].tipo;
    if (tdim === 'numero') {
      if (med !== null && med !== dim) {
        const sm = amostraDispersao(ctx, dim, med, mascara, 4000);
        const r = pearson(ctx.armaz[dim].v, ctx.armaz[med].v, n, Math.max(1, Math.floor(n / 300000)));
        return { tipo: 'dispersao', x: sm.x, y: sm.y, xNome: ctx.metas[dim].nome, yNome: ctx.metas[med].nome, correlacao: r ? r.r : null, considerados, pontos: sm.x.length };
      }
      const v = valoresFinitos(ctx.armaz[dim].v, n);
      let vs = v;
      if (mascara) { const arr = []; for (let r = 0; r < n; r++) if (mascara[r] && ctx.armaz[dim].v[r] === ctx.armaz[dim].v[r]) arr.push(ctx.armaz[dim].v[r]); vs = Float64Array.from(arr); }
      vs.sort();
      return { tipo: 'histograma', coluna: ctx.metas[dim].nome, ...histograma(vs, quantil(vs, 0.005), quantil(vs, 0.995), 50), considerados };
    }
    const agg = med === null ? 'contagem' : prm.agregacao || 'soma';
    let segCods = null, segRot = [];
    if (seg >= 0 && seg !== dim && ctx.armaz[seg] && ctx.armaz[seg].rotulos) {
      const cnt = new Float64Array(ctx.armaz[seg].rotulos.length);
      for (let r = 0; r < n; r++) if (!mascara || mascara[r]) cnt[ctx.armaz[seg].v[r]]++;
      const ord = [...cnt.keys()].filter((j) => cnt[j] > 0).sort((a, b) => cnt[b] - cnt[a]);
      const top = ord.slice(0, 6);
      segCods = new Int32Array(cnt.length).fill(top.length);
      top.forEach((j, z) => { segCods[j] = z; });
      segRot = top.map((j) => ctx.armaz[seg].rotulos[j]);
      if (ord.length > 6) segRot.push('Outros');
    }
    const S = segCods ? segRot.length : 1;
    const grupos = new Map();
    const mv = med === null ? null : ctx.armaz[med].v;
    const dv = ctx.armaz[dim].v;
    const grao = prm.grao || 'mes';
    for (let r = 0; r < n; r++) {
      if (mascara && !mascara[r]) continue;
      let kk;
      if (tdim === 'data') { const d = dv[r]; if (d === NULO_DATA || d < DIA_MIN || d > HOJE + 366) continue; kk = balde(d, grao); } else kk = dv[r];
      let g = grupos.get(kk);
      if (!g) { g = { cont: new Float64Array(S), soma: new Float64Array(S), val: new Float64Array(S), min: new Float64Array(S).fill(Infinity), max: new Float64Array(S).fill(-Infinity) }; grupos.set(kk, g); }
      const z = segCods ? segCods[ctx.armaz[seg].v[r]] : 0;
      g.cont[z]++;
      if (mv) { const x = mv[r]; if (x === x) { g.soma[z] += x; g.val[z]++; if (x < g.min[z]) g.min[z] = x; if (x > g.max[z]) g.max[z] = x; } }
    }
    const valor = (g, z) => {
      switch (agg) {
        case 'media': return g.val[z] ? g.soma[z] / g.val[z] : null;
        case 'min': return g.val[z] ? g.min[z] : null;
        case 'max': return g.val[z] ? g.max[z] : null;
        case 'soma': return g.soma[z];
        default: return g.cont[z];
      }
    };
    const total = (g) => { let s = 0; for (let z = 0; z < S; z++) { const v = valor(g, z); if (v !== null) s += agg === 'media' || agg === 'min' || agg === 'max' ? 0 : v; } return s; };
    let chavesG = [...grupos.keys()];
    let outros = null, omitidos = 0;
    if (tdim === 'data') chavesG.sort((a, b) => a - b);
    else {
      const metrica = (kk) => {
        const g = grupos.get(kk);
        if (agg === 'media' || agg === 'min' || agg === 'max') { let best = -Infinity; for (let z = 0; z < S; z++) { const v = valor(g, z); if (v !== null && v > best) best = v; } return best; }
        return total(g);
      };
      chavesG.sort(prm.ordem === 'rotulo' ? (a, b) => String(ctx.armaz[dim].rotulos[a]).localeCompare(String(ctx.armaz[dim].rotulos[b]), 'pt-BR', { numeric: true }) : (a, b) => metrica(b) - metrica(a));
      const topN = Math.max(3, Math.min(100, Number(prm.topN) || 15));
      if (chavesG.length > topN) {
        const resto = chavesG.slice(topN);
        omitidos = resto.length;
        if (agg === 'soma' || agg === 'contagem') {
          outros = new Array(S).fill(0);
          for (const kk of resto) { const g = grupos.get(kk); for (let z = 0; z < S; z++) outros[z] += valor(g, z) || 0; }
        }
        chavesG = chavesG.slice(0, topN);
      }
    }
    const rotulos = chavesG.map((kk) => (tdim === 'data' ? rotuloBalde(kk, grao) : ctx.armaz[dim].rotulos[kk]));
    const series = [];
    for (let z = 0; z < S; z++) {
      const valores = chavesG.map((kk) => valor(grupos.get(kk), z));
      if (outros) valores.push(outros[z]);
      series.push({ nome: segCods ? segRot[z] : agg === 'contagem' ? 'Registros' : `${{ soma: 'Soma', media: 'Média', min: 'Mínimo', max: 'Máximo' }[agg]} de ${ctx.metas[med].nome}`, valores });
    }
    if (outros) rotulos.push(`Outros (${omitidos})`);
    let totalGeral = 0;
    if (agg === 'soma' || agg === 'contagem') for (const g of grupos.values()) totalGeral += total(g);
    return { tipo: tdim === 'data' ? 'tempo' : 'categorias', rotulos, series, agregacao: agg, totalGeral, considerados, omitidos: outros ? 0 : omitidos, grupos: grupos.size,
      dimensao: ctx.metas[dim].nome, medida: med === null ? null : ctx.metas[med].nome, segmento: segCods ? ctx.metas[seg].nome : null };
  }

  function valoresColuna(ctx, nomeC, limite = 300) {
    const c = ctx.metas.findIndex((m) => m.nome === nomeC);
    if (c < 0 || !ctx.armaz[c] || !ctx.armaz[c].rotulos) return [];
    const a = ctx.armaz[c];
    const cnt = new Float64Array(a.rotulos.length);
    for (let r = 0; r < ctx.n; r++) cnt[a.v[r]]++;
    return [...cnt.keys()].filter((j) => cnt[j] > 0).sort((x, y) => cnt[y] - cnt[x]).slice(0, limite).map((j) => ({ valor: a.rotulos[j], linhas: cnt[j] }));
  }

  return { OPCOES_PADRAO, REGRAS, processar, explorar, valoresColuna, criarParser, parseNum, parseData, inferirTipos };
})();
if (typeof module !== 'undefined') module.exports = Motor;
