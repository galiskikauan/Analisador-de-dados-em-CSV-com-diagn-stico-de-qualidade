/* Datalume · app.js — interface: navegação, upload, renderização das etapas e relatório. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const G = Graficos;
  const nfs = {};
  const NF = (c) => (nfs[c] = nfs[c] || new Intl.NumberFormat('pt-BR', { maximumFractionDigits: c, minimumFractionDigits: c }));
  const n0 = (v) => (Number.isFinite(v) ? NF(0).format(v) : '-');
  const fmt = (v) => G.formatar(v);
  const pct = (v, c = 1) => (Number.isFinite(v) ? NF(c).format(v * 100) + '%' : '-');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const minusc1 = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  const dataBR = (iso) => (iso ? iso.split('-').reverse().join('/') : '-');
  const TIPOS = { numero: 'Número', data: 'Data', categoria: 'Categoria', codigo: 'Código', texto: 'Texto livre', booleano: 'Sim/Não', vazia: 'Vazia' };
  const COR_TIPO = { numero: '#2563eb', data: '#16a34a', categoria: '#f59e0b', codigo: '#7c3aed', texto: '#db2777', booleano: '#0891b2', vazia: '#94a3b8' };
  const CLASSE_COR = { Estrutura: '#64748b', 'Padronização': '#2563eb', Validade: '#0891b2', 'Correção': '#16a34a', 'Investigação': '#d97706', Unicidade: '#7c3aed' };
  const ROTULO_DESC = { qualidade: 'Qualidade', tendencia: 'Tendência', concentracao: 'Concentração', segmento: 'Segmentos', relacao: 'Relações', distribuicao: 'Distribuição' };
  const NIVEL = { fato: 'Fato', atencao: 'Atenção', hipotese: 'Hipótese' };

  const st = { arquivo: null, nome: '', resumo: null, worker: null, pedido: 0, arquivoTratado: null, temArquivo: false, filtroValores: new Set(), classeRegra: 'Todas', tipoDesc: 'todas' };

  /* ================= tema ================= */
  function aplicarTema(t) { document.documentElement.dataset.tema = t; try { localStorage.setItem('datalume-tema', t); } catch (e) { /* sem storage */ } }
  let temaSalvo = null;
  try { temaSalvo = localStorage.getItem('datalume-tema'); } catch (e) { /* noop */ }
  aplicarTema(temaSalvo || (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'escuro' : 'claro'));
  $('tema-btn').addEventListener('click', () => { aplicarTema(document.documentElement.dataset.tema === 'escuro' ? 'claro' : 'escuro'); G.redesenharTodos(); });

  /* ================= navegação ================= */
  const ORDEM = ['inicio', 'visao', 'diagnostico', 'tratamento', 'colunas', 'explorar', 'descobertas', 'conclusao'];
  function ir(id, semHistorico) {
    if (!$(id)) id = 'inicio';
    if (id !== 'inicio' && id !== 'metodo' && !st.resumo) id = 'inicio';
    document.querySelectorAll('.secao').forEach((s) => s.classList.toggle('ativa', s.id === id));
    document.querySelectorAll('[data-ir]').forEach((b) => { if (b.classList.contains('etapa')) b.classList.toggle('ativa', b.dataset.ir === id); });
    const idx = ORDEM.indexOf(id);
    document.querySelectorAll('.etapa').forEach((b) => b.classList.toggle('feita', st.resumo && ORDEM.indexOf(b.dataset.ir) < idx && b.dataset.ir !== 'inicio'));
    fecharMenu();
    window.scrollTo({ top: 0 });
    if (!semHistorico && location.hash !== '#' + id) history.replaceState(null, '', '#' + id);
    requestAnimationFrame(() => G.atualizarVisiveis($(id)));
  }
  document.querySelectorAll('[data-ir]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); if (!b.disabled) ir(b.dataset.ir); }));
  window.addEventListener('hashchange', () => ir(location.hash.slice(1), true));
  function fecharMenu() { $('lateral').classList.remove('aberta'); $('veu').classList.remove('ativo'); $('menu-btn').setAttribute('aria-expanded', 'false'); }
  $('menu-btn').addEventListener('click', () => {
    const aberto = $('lateral').classList.toggle('aberta');
    $('veu').classList.toggle('ativo', aberto); $('menu-btn').setAttribute('aria-expanded', String(aberto));
  });
  $('veu').addEventListener('click', fecharMenu);
  if (location.protocol === 'file:') $('aviso-file').classList.remove('oculto');

  /* ================= upload ================= */
  const zona = $('zona');
  $('arquivo').addEventListener('change', (e) => escolher(e.target.files[0]));
  zona.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('arquivo').click(); } });
  ['dragenter', 'dragover'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add('arrastando'); }));
  ['dragleave', 'drop'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.remove('arrastando'); }));
  zona.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) escolher(e.dataTransfer.files[0]); });

  function escolher(f, nome) {
    if (!f) return;
    if (/\.(xlsx|xls|xlsm|ods)$/i.test(f.name || '')) { mostrarErro('Planilhas do Excel ainda não são lidas diretamente. No Excel, use Arquivo > Salvar como > CSV UTF-8 e envie o CSV.'); return; }
    st.arquivo = f; st.nome = nome || f.name;
    $('zona-titulo').textContent = st.nome;
    $('zona-detalhe').textContent = `${NF(1).format(f.size / 1048576)} MB · pronto para analisar`;
    zona.classList.add('pronta');
    $('btn-processar').disabled = false;
    $('erro').classList.add('oculto');
  }
  $('btn-exemplo').addEventListener('click', () => {
    const csv = gerarExemplo();
    escolher(new Blob([csv], { type: 'text/csv' }), 'exemplo_vendas.csv');
    if (!$('contexto').value) $('contexto').value = 'Pedidos de venda de 2024 e 2025 de uma rede de varejo fictícia. Cada linha é um pedido de um produto.';
    processar();
  });
  $('btn-processar').addEventListener('click', processar);
  $('nova-btn').addEventListener('click', () => { ir('inicio'); });

  function opcoes() {
    return { duplicatas: $('o-duplicatas').value, kExtremo: Number($('o-k').value), unificarGrafias: $('o-grafias').checked,
      corrigirDescricoes: $('o-descricoes').checked, recuperarCalculo: $('o-calculo').checked, gerarArquivo: $('o-arquivo').checked };
  }
  function processar() {
    if (!st.arquivo) return;
    if (st.worker) st.worker.terminate();
    try { st.worker = new Worker('worker.js'); } catch (e) {
      mostrarErro('O navegador não conseguiu iniciar o processamento. Abra a página por um endereço http(s), e não direto do disco.'); return;
    }
    st.resumo = null; st.arquivoTratado = null;
    document.querySelectorAll('.etapa').forEach((b) => { if (b.dataset.ir !== 'inicio') b.disabled = true; });
    $('erro').classList.add('oculto');
    $('btn-processar').disabled = true; $('btn-exemplo').disabled = true;
    $('progresso').classList.remove('oculto');
    progresso('Preparando', 0);
    st.worker.onmessage = receber;
    st.worker.onerror = (e) => mostrarErro('Erro no processamento: ' + (e.message || 'desconhecido'));
    st.worker.postMessage({ tipo: 'processar', arquivo: st.arquivo, opcoes: opcoes(), nome: st.nome });
  }
  function progresso(fase, p) {
    $('barra-interna').style.width = Math.round(p * 100) + '%';
    $('progresso-texto').textContent = `${fase} · ${Math.round(p * 100)}%`;
  }
  function mostrarErro(msg) {
    $('erro').textContent = msg; $('erro').classList.remove('oculto');
    $('progresso').classList.add('oculto');
    $('btn-processar').disabled = !st.arquivo; $('btn-exemplo').disabled = false;
  }
  const pendentes = new Map();
  function receber(e) {
    const m = e.data;
    if (m.tipo === 'progresso') progresso(m.fase, m.p);
    else if (m.tipo === 'erro') mostrarErro(m.mensagem);
    else if (m.tipo === 'resumo') {
      st.resumo = m.resumo; st.temArquivo = m.temArquivo;
      $('progresso-texto').textContent = `Concluído em ${NF(1).format(m.resumo.segundos)} s · ${n0(m.resumo.linhasLidas)} registros`;
      $('btn-processar').disabled = false; $('btn-exemplo').disabled = false;
      document.querySelectorAll('.etapa').forEach((b) => { b.disabled = false; });
      $('arquivo-atual').textContent = st.nome; $('arquivo-atual').classList.remove('oculto');
      $('nova-btn').classList.remove('oculto');
      renderTudo();
      ir('visao');
    } else if (m.tipo === 'explorar' && m.id === st.pedido) renderExplorar(m.resultado);
    else if (m.tipo === 'valores') { const cb = pendentes.get(m.id); if (cb) { pendentes.delete(m.id); cb(m.valores); } }
    else if (m.tipo === 'arquivo') { st.arquivoTratado = m.blob; baixar(m.blob, nomeTratado()); }
  }
  const nomeTratado = () => st.nome.replace(/\.[^.]+$/, '') + '_tratado.csv';

  /* ================= helpers ================= */
  function tabela(el, dados, cols, limite = 500) {
    if (!dados.length) { $(el).innerHTML = '<p class="tabela-vazia">Nada para mostrar.</p>'; return; }
    const cab = cols.map((c) => `<th class="${c.n ? 'num' : ''}" scope="col">${esc(c.r)}</th>`).join('');
    const linhas = dados.slice(0, limite).map((d) => '<tr>' + cols.map((c) => {
      const v = c.f ? c.f(d[c.k], d) : d[c.k];
      return `<td class="${c.n ? 'num' : ''}">${c.html ? v : esc(v)}</td>`;
    }).join('') + '</tr>').join('');
    $(el).innerHTML = `<table><thead><tr>${cab}</tr></thead><tbody>${linhas}</tbody></table>` +
      (dados.length > limite ? `<p class="tabela-vazia">Mostrando ${limite} de ${n0(dados.length)}.</p>` : '');
  }
  const tipoBadge = (t, titulo) => `<span class="tipo tipo-${t}" title="${esc(titulo || '')}">${TIPOS[t] || t}</span>`;
  const miniBarra = (p) => `<div class="mini-barra"><div class="trilho"><i style="width:${Math.max(0, Math.min(100, p * 100))}%"></i></div><span>${pct(p, p < 1 && p > 0.995 ? 2 : 1)}</span></div>`;
  function baixar(conteudo, nome, tipo = 'text/csv;charset=utf-8') {
    const blob = conteudo instanceof Blob ? conteudo : new Blob([conteudo], { type: tipo });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nome;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
  function csv(linhas, cols) {
    const c = (v) => { const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    return '\ufeff' + [cols.map((x) => x[1]).join(';')].concat(linhas.map((l) => cols.map((x) => c(l[x[0]])).join(';'))).join('\n');
  }
  const colunaData = () => st.resumo.colunas.filter((c) => c.tipo === 'data' && c.n).sort((a, b) => b.n - a.n)[0] || null;

  /* ================= render geral ================= */
  function renderTudo() {
    renderVisao(); renderDiagnostico(); renderTratamento(); prepararColunas(); prepararExplorar(); renderDescobertas(); renderConclusao();
  }

  /* ================= visão geral ================= */
  function renderVisao() {
    const r = st.resumo, q = r.qualidade;
    const corrigidas = r.corrigidas, sinal = r.sinalizadas;
    $('veredito').className = 'veredito ' + q.veredito.nivel;
    $('veredito').innerHTML = `<div class="nota-geral">${n0(q.depois.geral)}<small>/100</small></div>
      <div><h3>${esc(q.veredito.texto)}</h3><p>Índice de qualidade da base original: <b>${n0(q.antes.geral)}</b>. Depois do tratamento: <b>${n0(q.depois.geral)}</b>.
      ${n0(corrigidas)} registros (${pct(corrigidas / r.linhasLidas)}) tiveram algum valor corrigido e ${n0(sinal)} (${pct(sinal / r.linhasLidas)}) ficaram sinalizados para validação.
      ${r.removidas ? `${n0(r.removidas)} linhas duplicadas foram removidas.` : 'Nenhum registro foi excluído.'}</p></div>`;
    const cd = colunaData();
    const kp = [
      ['Registros', n0(r.linhasLidas), r.removidas ? `${n0(r.linhasFinais)} após remover duplicatas` : ''],
      ['Colunas', n0(r.nColunas), Object.entries(r.tipos).map(([t, q2]) => `${q2} ${TIPOS[t].toLowerCase()}`).join(' · ')],
      cd ? ['Período', `${dataBR(cd.min)}`, `até ${dataBR(cd.max)} (${cd.nome})`] : ['Datas', '-', 'nenhuma coluna de data'],
      ['Corrigidos', n0(corrigidas), pct(corrigidas / r.linhasLidas) + ' dos registros'],
      ['Sinalizados', n0(sinal), pct(sinal / r.linhasLidas) + ' para validar'],
      ['Processamento', NF(1).format(r.segundos) + ' s', `${NF(1).format(r.arquivo.bytes / 1048576)} MB no navegador`],
    ];
    $('kpis-visao').innerHTML = kp.map(([a, b, c]) => `<div class="kpi"><span>${esc(a)}</span><strong>${esc(b)}</strong><small>${esc(c)}</small></div>`).join('');
    const tipos = Object.entries(r.tipos);
    G.desenhar($('g-tipos'), G.rosca({ rotulos: tipos.map(([t]) => TIPOS[t]), valores: tipos.map(([, v]) => v), cores: tipos.map(([t]) => COR_TIPO[t]), arquivo: 'tipos-de-coluna' }));
    G.desenhar($('g-qualidade'), G.qualidade(q));
    tabela('tab-colunas', r.colunas, [
      { k: 'nome', r: 'Coluna', html: true, f: (v, c) => `<b>${esc(v)}</b>${c.chave && c.chave.ehChave ? ' <span class="selo classe">chave</span>' : ''}` },
      { k: 'tipo', r: 'Tipo', html: true, f: (v, c) => tipoBadge(v, c.motivoTipo) },
      { k: 'preenchimento', r: 'Preenchimento', html: true, f: (v) => miniBarra(v) },
      { k: 'distintos', r: 'Distintos', n: true, f: (v) => (v === null || v === undefined ? '-' : n0(v)) },
      { k: 'nome', r: 'Resumo', f: (v, c) => resumoColuna(c) },
      { k: 'motivoTipo', r: 'Por que este tipo' },
    ]);
    const av = [`Codificação: ${r.arquivo.encoding.toUpperCase()}`, `Separador: ${({ ';': 'ponto e vírgula', ',': 'vírgula', '\t': 'tabulação', '|': 'barra vertical' })[r.arquivo.separador]}`].concat(r.arquivo.avisos);
    $('avisos-arquivo').innerHTML = `<h3>Leitura do arquivo</h3><ul>${av.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>`;
    $('avisos-arquivo').classList.remove('oculto');
  }
  function resumoColuna(c) {
    if (c.tipo === 'numero' && c.n) return `média ${fmt(c.media)} · mediana ${fmt(c.mediana)} · de ${fmt(c.min)} a ${fmt(c.max)}`;
    if (c.tipo === 'data' && c.n) return `${dataBR(c.min)} a ${dataBR(c.max)}`;
    if (c.top && c.top.length) return c.tipo === 'codigo' && c.unicidade > 0.9 ? `${pct(c.unicidade)} de valores únicos` : `mais comum: ${c.top[0].valor} (${pct(c.top[0].pct)})`;
    if (c.tipo === 'texto') return `texto com ${n0(c.comprimentoMedio)} caracteres em média`;
    if (c.tipo === 'vazia') return 'sem valores';
    return '-';
  }

  /* ================= diagnóstico ================= */
  const DIM = [
    ['completude', 'Completude', 'Quanto das células tem um valor real (vazios disfarçados contam como vazio).'],
    ['validade', 'Validade', 'Quanto dos valores combina com o tipo da coluna e é plausível.'],
    ['unicidade', 'Unicidade', 'Ausência de linhas duplicadas e de identificadores repetidos.'],
    ['consistencia', 'Consistência', 'Mesmo valor sempre escrito igual, descrições coerentes com os códigos e contas que fecham.'],
  ];
  const EXPLICA_PROB = {
    vazios: 'Campos sem valor. Depois do tratamento, inclui os vazios disfarçados e os valores inválidos que viraram vazio, por isso pode aumentar.',
    marcadores: 'Textos como NULL, N/A ou "-" no lugar de um valor real.', espacos: 'Espaços no início, no fim ou repetidos.',
    grafias: 'Mesmo valor escrito com diferença de maiúsculas, acentos ou espaços.', invalidos: 'Texto em coluna de número ou de data, ou data que não existe (ex.: 31/02).',
    implausiveis: 'Datas antes de 1900 ou mais de um ano no futuro.', descricoes: 'Mesmo código com descrições diferentes.',
    formula: 'A conta A × B = C não fecha.', recuperaveis: 'Um valor da conta está vazio, mas dá para calcular pelos outros dois.',
    duplicadas: 'Linhas com todos os campos iguais.', chaves: 'Valor repetido em coluna que deveria ser única.',
    extremos: 'Valores muito fora da faixa típica da coluna.', negativos: 'Negativos raros em coluna quase sempre positiva.', estrutura: 'Linhas com mais ou menos campos que o cabeçalho.',
  };
  function situacao(p) {
    if (!p.antes && !p.depois) return '<span class="delta-igual">Não encontrado</span>';
    if (p.id === 'vazios' && p.depois > p.antes) return '<span class="selo classe">Revelado</span>';
    if (!p.depois) return '<span class="delta-ok">Resolvido</span>';
    if (p.depois < p.antes) return '<span class="delta-ok">Reduzido</span>';
    return '<span class="selo atencao">Sinalizado</span>';
  }
  function renderDiagnostico() {
    const r = st.resumo, q = r.qualidade;
    $('dimensoes').innerHTML = DIM.map(([k, nome, txt]) => `<div class="dimensao"><b>${nome}<span>${n0(q.antes[k])} → ${n0(q.depois[k])}</span></b>
      <div class="trilho"><i style="width:${q.depois[k]}%"></i></div><p>${txt} Peso no índice: ${pct(q.pesos[k], 0)}.</p></div>`).join('');
    const ord = r.problemas.slice().sort((a, b) => (b.antes || b.depois ? 1 : 0) - (a.antes || a.depois ? 1 : 0));
    tabela('tab-problemas', ord, [
      { k: 'nome', r: 'Problema', html: true, f: (v, p) => `<b>${esc(v)}</b><br><small class="nota">${esc(EXPLICA_PROB[p.id] || '')}</small>` },
      { k: 'antes', r: 'Antes', n: true, f: n0 }, { k: 'depois', r: 'Depois', n: true, f: n0 },
      { k: 'id', r: 'Situação', html: true, f: (v, p) => situacao(p) },
    ]);
    const cols = r.colunas.filter((c) => c.tipo !== 'vazia').map((c) => ({ nome: c.nome, vazio: c.vaziosAntes + c.marcadores, inv: c.invalidos, graf: c.variacao ? c.variacao.celulas : 0, esp: c.espacos, ext: c.extremos + (c.negativosRaros || 0) }))
      .filter((c) => c.vazio + c.inv + c.graf + c.esp + c.ext > 0).sort((a, b) => (b.vazio + b.inv + b.graf + b.esp + b.ext) - (a.vazio + a.inv + a.graf + a.esp + a.ext)).slice(0, 25);
    G.desenhar($('g-problemas-coluna'), G.barras({ rotulos: cols.map((c) => c.nome), empilhado: true, horizontal: true, arquivo: 'problemas-por-coluna', vazio: 'Nenhum problema por coluna encontrado.', series: [
      { nome: 'Vazios', valores: cols.map((c) => c.vazio), cor: '#94a3b8' }, { nome: 'Inválidos', valores: cols.map((c) => c.inv), cor: '#dc2626' },
      { nome: 'Grafias diferentes', valores: cols.map((c) => c.graf), cor: '#f59e0b' }, { nome: 'Espaços extras', valores: cols.map((c) => c.esp), cor: '#60a5fa' },
      { nome: 'Extremos/negativos', valores: cols.map((c) => c.ext), cor: '#7c3aed' }] }));
  }

  /* ================= tratamento ================= */
  function renderTratamento() {
    const r = st.resumo, rel = r.relacoes;
    const cards = [];
    rel.formulas.forEach((f) => cards.push(`<div class="relacao"><div class="rel-tipo">Fórmula</div><div class="rel-expr">${esc(f.a)} × ${esc(f.b)} = ${esc(f.c)}</div>
      <p>Vale em ${pct(f.taxaAmostra)} da amostra. ${n0(f.violacoes)} registros não conferem (sinalizados)${f.recuperaveis ? `; ${n0(f.recuperados)} de ${n0(f.recuperaveis)} valores ausentes foram calculados` : ''}.</p></div>`));
    rel.dependencias.forEach((d) => cards.push(`<div class="relacao"><div class="rel-tipo">Código → descrição</div><div class="rel-expr">${esc(d.a)} → ${esc(d.b)}</div>
      <p>Cada código tem uma descrição predominante. ${n0(d.corrigidos)} descrições corrigidas e ${n0(d.preenchidos)} preenchidas${d.ambiguos ? `; ${n0(d.ambiguos)} códigos com duas descrições em uso ficaram como estavam` : ''}.</p></div>`));
    rel.chaves.filter((c) => c.ehChave).forEach((c) => cards.push(`<div class="relacao"><div class="rel-tipo">Identificador</div><div class="rel-expr">${esc(c.coluna)}</div>
      <p>${pct(c.unicidade, 2)} de valores únicos. ${c.repetidos ? `${n0(c.repetidos)} valores aparecem mais de uma vez (sinalizados).` : 'Nenhuma repetição.'}</p></div>`));
    $('relacoes').innerHTML = cards.length ? cards.join('') : '<p class="nota">Nenhuma relação estrutural forte entre colunas foi encontrada. As regras de padronização e validade continuam valendo.</p>';
    const classes = ['Todas'].concat([...new Set(r.regras.map((x) => x.classe))]);
    $('filtro-classe').innerHTML = classes.map((c) => `<button type="button" class="chip" aria-pressed="${c === st.classeRegra}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
    $('filtro-classe').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { st.classeRegra = b.dataset.c; renderTratamento(); }));
    const lista = r.regras.filter((x) => st.classeRegra === 'Todas' || x.classe === st.classeRegra).sort((a, b) => b.registros - a.registros);
    tabela('tab-regras', lista, [
      { k: 'id', r: 'Regra', html: true, f: (v) => `<b>${v}</b>` }, { k: 'classe', r: 'Classe', html: true, f: (v) => `<span class="selo classe">${esc(v)}</span>` },
      { k: 'nome', r: 'Problema' }, { k: 'tratamento', r: 'O que foi feito' }, { k: 'motivo', r: 'Por quê' }, { k: 'risco', r: 'Risco' },
      { k: 'registros', r: 'Registros', n: true, f: (v, x) => (v ? `${n0(v)} (${pct(x.pct, 2)})` : '0') },
      { k: 'colunas', r: 'Colunas', f: (v) => v.slice(0, 3).map((c) => c.coluna).join(', ') + (v.length > 3 ? ` +${v.length - 3}` : '') },
    ]);
    const comReg = r.regras.filter((x) => x.registros > 0).sort((a, b) => b.registros - a.registros);
    G.desenhar($('g-regras'), G.barras({ rotulos: comReg.map((x) => `${x.id} · ${x.nome}`), valores: comReg.map((x) => x.registros), nome: 'Registros', horizontal: true,
      cores: comReg.map((x) => CLASSE_COR[x.classe]), arquivo: 'registros-por-regra', vazio: 'Nenhuma regra precisou ser aplicada.' }));
    const sel = $('sel-regra');
    const atual = sel.value;
    sel.innerHTML = comReg.map((x) => `<option value="${x.id}">${x.id} · ${esc(x.nome)} (${n0(x.registros)})</option>`).join('') || '<option value="">Nenhuma regra aplicada</option>';
    if (comReg.some((x) => x.id === atual)) sel.value = atual;
    sel.onchange = renderExemplos; renderExemplos();
    const d = $('downloads'); d.innerHTML = '';
    const botao = (rot, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn secundario pequeno'; b.textContent = rot; b.addEventListener('click', fn); d.appendChild(b); };
    if (st.temArquivo) botao('Base tratada (CSV)', () => { if (st.arquivoTratado) baixar(st.arquivoTratado, nomeTratado()); else st.worker.postMessage({ tipo: 'arquivo' }); });
    botao('Log de decisões (CSV)', () => baixar(csv(r.regras.map((x) => ({ ...x, colunasTxt: x.colunas.map((c) => `${c.coluna} (${c.registros})`).join(', ') })),
      [['id', 'regra'], ['classe', 'classe'], ['nome', 'problema'], ['tratamento', 'tratamento'], ['motivo', 'justificativa'], ['risco', 'risco'], ['registros', 'registros'], ['colunasTxt', 'colunas']]), 'log_decisoes.csv'));
    botao('Problemas antes/depois (CSV)', () => baixar(csv(r.problemas, [['nome', 'problema'], ['antes', 'antes'], ['depois', 'depois']]), 'problemas_qualidade.csv'));
    botao('Perfil das colunas (CSV)', () => baixar(csv(r.colunas.map((c) => ({ ...c, resumo: resumoColuna(c) })), [['nome', 'coluna'], ['tipo', 'tipo'], ['preenchimento', 'preenchimento'], ['distintos', 'distintos'], ['resumo', 'resumo'], ['motivoTipo', 'motivo do tipo']]), 'perfil_colunas.csv'));
    botao('Resumo completo (JSON)', () => baixar(JSON.stringify(r, null, 2), 'resumo_analise.json', 'application/json'));
  }
  function renderExemplos() {
    const id = $('sel-regra').value;
    const ex = (id && st.resumo.exemplos[id]) || [];
    tabela('tab-exemplos', ex, [{ k: 'linha', r: 'Linha', n: true, f: n0 }, { k: 'coluna', r: 'Coluna' }, { k: 'antes', r: 'Antes' }, { k: 'depois', r: 'Depois' }]);
  }

  /* ================= colunas ================= */
  function prepararColunas() {
    const r = st.resumo;
    $('sel-coluna').innerHTML = r.colunas.map((c, i) => `<option value="${i}">${esc(c.nome)} · ${TIPOS[c.tipo]}</option>`).join('');
    const inicial = r.colunas.findIndex((c) => c.nome === r.medidas[0]);
    $('sel-coluna').value = String(inicial >= 0 ? inicial : 0);
    $('sel-coluna').onchange = renderPerfil;
    renderPerfil();
  }
  function renderPerfil() {
    const c = st.resumo.colunas[Number($('sel-coluna').value)];
    const est = [], leit = [];
    est.push(['Preenchimento', pct(c.preenchimento)], ['Vazios', n0(c.faltantes)]);
    let grafico = null, grafico2 = null;
    if (c.preenchimento < 1 && c.faltantes) leit.push(`${pct(1 - c.preenchimento)} dos registros não têm valor nesta coluna.`);
    if (c.tipo === 'numero' && c.n) {
      est.push(['Média', fmt(c.media)], ['Mediana', fmt(c.mediana)], ['Mínimo', fmt(c.min)], ['Máximo', fmt(c.max)], ['1º quartil', fmt(c.q1)], ['3º quartil', fmt(c.q3)],
        ['Desvio-padrão', fmt(c.desvio)], ['Soma', fmt(c.soma)], ['Extremos', n0(c.extremos)], ['Negativos', n0(c.negativos)]);
      leit.push(`Metade dos registros tem valor até <b>${fmt(c.mediana)}</b>. O registro típico (os 50% do meio) fica entre ${fmt(c.q1)} e ${fmt(c.q3)}.`);
      if (c.mediana && c.media / c.mediana > 1.2) leit.push(`A média (${fmt(c.media)}) é maior que a mediana, porque alguns valores altos puxam a média para cima. Para descrever o registro típico, prefira a mediana.`);
      else if (c.mediana && c.media / c.mediana < 0.8) leit.push(`A média (${fmt(c.media)}) é menor que a mediana, porque alguns valores baixos puxam a média para baixo.`);
      else leit.push('Média e mediana são próximas: a distribuição é razoavelmente equilibrada.');
      if (c.extremos) leit.push(`${n0(c.extremos)} valores foram sinalizados como extremos${c.cercas ? ` (fora da faixa ${fmt(c.cercas[0])} a ${fmt(c.cercas[1])})` : ''}. Eles foram mantidos.`);
      if (c.negativosRaros) leit.push(`${n0(c.negativosRaros)} valores negativos aparecem numa coluna quase sempre positiva. Confira se são estornos ou erro de sinal.`);
      if (c.zeros > c.n * 0.2) leit.push(`${pct(c.zeros / c.n)} dos valores são zero.`);
      if (c.inteiros) leit.push('Todos os valores são inteiros, o que é típico de quantidades e contagens.');
      if (c.invalidos) leit.push(`${n0(c.invalidos)} valores não eram números (ex.: ${c.exInvalidos.map((x) => `"${esc(x)}"`).join(', ')}) e viraram vazio.`);
      grafico = G.histograma({ ...c.histograma, coluna: c.nome, arquivo: 'distribuicao-' + c.nome });
    } else if (c.tipo === 'data' && c.n) {
      est.push(['Início', dataBR(c.min)], ['Fim', dataBR(c.max)], ['Dias com registro', n0(c.diasDistintos)], ['Período (dias)', n0(c.periodoDias)], ['Implausíveis', n0(c.implausiveis)]);
      const pm = c.porMes.slice().sort((a, b) => b.linhas - a.linhas)[0];
      leit.push(`Os registros vão de <b>${dataBR(c.min)}</b> a <b>${dataBR(c.max)}</b>, ao longo de ${c.porMes.length} meses.`);
      if (pm) leit.push(`O mês com mais registros foi ${pm.rotulo} (${n0(pm.linhas)}).`);
      const fds = c.porDiaSemana[5].linhas + c.porDiaSemana[6].linhas, tot = c.porDiaSemana.reduce((s, x) => s + x.linhas, 0);
      if (tot) leit.push(fds / tot < 0.1 ? `Só ${pct(fds / tot)} dos registros caem no fim de semana: a operação acontece principalmente em dias úteis.` : `${pct(fds / tot)} dos registros caem no fim de semana.`);
      if (c.diasDistintos && c.periodoDias && c.diasDistintos / c.periodoDias < 0.6) leit.push(`Só ${pct(c.diasDistintos / c.periodoDias)} dos dias do período têm registro: há lacunas ou a coluna guarda datas esparsas.`);
      if (c.invalidos) leit.push(`${n0(c.invalidos)} valores não eram datas válidas e viraram vazio.`);
      grafico = G.linha({ rotulos: c.porMes.map((x) => x.rotulo), valores: c.porMes.map((x) => x.linhas), nome: 'Registros', area: true, arquivo: 'registros-por-mes' });
      grafico2 = G.barras({ rotulos: c.porDiaSemana.map((x) => x.rotulo), valores: c.porDiaSemana.map((x) => x.linhas), nome: 'Registros', horizontal: false });
    } else if (c.top) {
      est.push(['Valores distintos', n0(c.distintos)], ['Mais comum', c.top[0] ? c.top[0].valor : '-'], ['Participação do mais comum', pct(c.participacaoTopo)], ['Registros por valor (média)', fmt(c.mediaPorValor)]);
      const top3 = c.top.slice(0, 3).reduce((s, x) => s + x.pct, 0);
      if (c.tipo === 'codigo' && c.unicidade > 0.95) leit.push(`${pct(c.unicidade)} dos valores são únicos: a coluna funciona como identificador${c.chave && c.chave.repetidos ? `, mas ${n0(c.chave.repetidos)} valores se repetem` : ''}.`);
      else {
        leit.push(`São <b>${n0(c.distintos)}</b> valores diferentes. O mais comum, "${esc(c.top[0].valor)}", aparece em ${pct(c.top[0].pct)} dos registros preenchidos.`);
        if (c.distintos > 3) leit.push(`Os 3 valores mais comuns somam ${pct(top3)}${top3 > 0.8 ? ': poucos valores dominam a coluna' : top3 < 0.3 ? ': os registros se espalham por muitos valores' : ''}.`);
      }
      if (c.variacao && c.variacao.grupos) leit.push(`${n0(c.variacao.grupos)} valores apareciam com grafias diferentes (ex.: ${c.variacao.exemplos[0].map((x) => `"${esc(x)}"`).join(', ')}) e foram unificados.`);
      if (c.cheio) leit.push('A coluna tem tantos valores diferentes que os menos frequentes foram agrupados como "(outros)" na análise.');
      grafico = G.barras({ rotulos: c.top.map((x) => x.valor), valores: c.top.map((x) => x.linhas), nome: 'Registros', arquivo: 'valores-' + c.nome });
    } else if (c.tipo === 'texto') {
      est.push(['Comprimento médio', n0(c.comprimentoMedio) + ' caracteres'], ['Maior texto', n0(c.comprimentoMax) + ' caracteres']);
      leit.push('Texto livre: os valores quase não se repetem e não são agrupados nos gráficos. Use para leitura caso a caso.');
    } else leit.push('A coluna não tem valores preenchidos.');
    $('perfil').innerHTML = `<div class="perfil-cab"><h3>${esc(c.nome)}</h3>${tipoBadge(c.tipo, c.motivoTipo)}<span class="nota" style="margin:0">${esc(c.motivoTipo || '')}</span></div>
      <div class="perfil-grade"><div><div class="estat">${est.map(([a, b]) => `<div><span>${esc(a)}</span><strong>${esc(b)}</strong></div>`).join('')}</div>
      <h3 style="margin-top:16px">Leitura</h3><ul class="leitura">${leit.map((l) => `<li>${l}</li>`).join('')}</ul></div>
      <div><div class="grafico" id="g-perfil"></div>${grafico2 ? '<h3 style="margin-top:12px">Por dia da semana</h3><div class="grafico" id="g-perfil2"></div>' : ''}</div></div>`;
    if (grafico) G.desenhar($('g-perfil'), grafico); else $('g-perfil').innerHTML = '';
    if (grafico2) G.desenhar($('g-perfil2'), grafico2);
  }

  /* ================= exploração ================= */
  function prepararExplorar() {
    const r = st.resumo;
    const cat = r.colunas.filter((c) => ['categoria', 'codigo', 'booleano'].includes(c.tipo) && c.distintos > 0 && !(c.chave && c.chave.ehChave) && c.unicidade < 0.9);
    const dat = r.colunas.filter((c) => c.tipo === 'data' && c.n);
    const num = r.colunas.filter((c) => c.tipo === 'numero' && c.n);
    const opt = (c) => `<option value="${esc(c.nome)}">${esc(c.nome)}</option>`;
    const grupo = (rot, lista) => (lista.length ? `<optgroup label="${rot}">${lista.map(opt).join('')}</optgroup>` : '');
    $('x-dim').innerHTML = grupo('Categorias e códigos', cat) + grupo('Datas (evolução no tempo)', dat) + grupo('Números (distribuição ou relação)', num);
    $('x-med').innerHTML = '<option value="__linhas">Quantidade de registros</option>' + num.map(opt).join('');
    const segs = cat.filter((c) => c.distintos <= 5000);
    $('x-seg').innerHTML = '<option value="">Não dividir</option>' + segs.map(opt).join('');
    $('x-fcol').innerHTML = '<option value="">Sem filtro</option>' + segs.map(opt).join('');
    $('x-dim').value = r.dimensoes[0] || (dat[0] && dat[0].nome) || (cat[0] && cat[0].nome) || (num[0] && num[0].nome) || '';
    $('x-med').value = r.medidas[0] || '__linhas';
    $('x-agg').value = 'soma'; $('x-seg').value = ''; $('x-fcol').value = '';
    st.filtroValores = new Set(); $('x-fvals').innerHTML = ''; $('x-fvals-resumo').textContent = 'Todos os valores';
    ['x-dim', 'x-grao', 'x-med', 'x-agg', 'x-seg', 'x-top', 'x-excl'].forEach((id) => { $(id).onchange = explorar; });
    $('x-fcol').onchange = () => { st.filtroValores = new Set(); carregarValoresFiltro(); explorar(); };
    carregarValoresFiltro();
    explorar();
  }
  function carregarValoresFiltro() {
    const col = $('x-fcol').value;
    $('x-fvals-c').classList.toggle('oculto', !col);
    if (!col) return;
    const id = ++st.pedido;
    pendentes.set(id, (vals) => {
      $('x-fvals').innerHTML = vals.map((v) => `<label><input type="checkbox" value="${esc(v.valor)}"> <span>${esc(v.valor)}</span><small>${n0(v.linhas)}</small></label>`).join('');
      $('x-fvals').onchange = () => {
        st.filtroValores = new Set([...$('x-fvals').querySelectorAll('input:checked')].map((i) => i.value));
        $('x-fvals-resumo').textContent = st.filtroValores.size ? `${st.filtroValores.size} valor(es) selecionado(s)` : 'Todos os valores';
        explorar();
      };
    });
    st.worker.postMessage({ tipo: 'valores', id, coluna: col });
  }
  let atrasoExp = null;
  function explorar() {
    clearTimeout(atrasoExp);
    atrasoExp = setTimeout(() => {
      const dimC = st.resumo.colunas.find((c) => c.nome === $('x-dim').value);
      if (!dimC) return;
      const tipo = dimC.tipo, med = $('x-med').value;
      $('x-grao-c').classList.toggle('oculto', tipo !== 'data');
      $('x-agg-c').classList.toggle('oculto', med === '__linhas' || tipo === 'numero');
      $('x-top-c').classList.toggle('oculto', !['categoria', 'codigo', 'booleano'].includes(tipo));
      $('x-seg').disabled = tipo === 'numero';
      st.pedido++;
      $('x-info').textContent = 'Calculando...';
      st.worker.postMessage({ tipo: 'explorar', id: st.pedido, parametros: {
        dimensao: dimC.nome, grao: $('x-grao').value, medida: med, agregacao: $('x-agg').value, segmento: tipo === 'numero' ? '' : $('x-seg').value,
        topN: Number($('x-top').value), excluirSinalizados: $('x-excl').checked, filtroColuna: $('x-fcol').value, filtroValores: [...st.filtroValores] } });
    }, 120);
  }
  function renderExplorar(res) {
    const el = $('g-explorar');
    const info = (t) => { $('x-info').textContent = t; };
    let leitura = '';
    if (res.tipo === 'vazio') { G.desenhar(el, () => ({ vazio: res.mensagem })); info(''); return; }
    if (res.tipo === 'dispersao') {
      $('x-titulo').textContent = `${res.yNome} em função de ${res.xNome}`;
      G.desenhar(el, G.dispersao({ ...res, arquivo: 'dispersao' }));
      info(`${n0(res.pontos)} pontos de amostra · ${n0(res.considerados)} registros considerados`);
      if (res.correlacao !== null) {
        const a = Math.abs(res.correlacao);
        leitura = `Correlação de ${NF(2).format(res.correlacao)}: ${a >= 0.7 ? 'associação forte' : a >= 0.4 ? 'associação moderada' : a >= 0.2 ? 'associação fraca' : 'praticamente sem associação linear'}${a >= 0.2 ? (res.correlacao > 0 ? ' (sobem juntas)' : ' (uma sobe enquanto a outra cai)') : ''}. Correlação não indica causa.`;
      }
      tabela('tab-explorar', res.x.slice(0, 200).map((x, i) => ({ x, y: res.y[i] })), [{ k: 'x', r: res.xNome, n: true, f: fmt }, { k: 'y', r: res.yNome, n: true, f: fmt }]);
    } else if (res.tipo === 'histograma') {
      $('x-titulo').textContent = `Distribuição de ${res.coluna}`;
      G.desenhar(el, G.histograma({ ...res, arquivo: 'distribuicao' }));
      info(`${n0(res.considerados)} registros considerados`);
      if (res.contagens) {
        const i = res.contagens.indexOf(Math.max(...res.contagens));
        leitura = `A faixa com mais registros vai de ${fmt(res.bordas[i])} a ${fmt(res.bordas[i + 1])}. Para comparar com outra medida, escolha uma coluna numérica em "Medida".`;
        tabela('tab-explorar', res.contagens.map((q, j) => ({ de: res.bordas[j], ate: res.bordas[j + 1], q })), [{ k: 'de', r: 'De', n: true, f: fmt }, { k: 'ate', r: 'Até', n: true, f: fmt }, { k: 'q', r: 'Registros', n: true, f: n0 }]);
      }
    } else {
      const aggNome = { soma: 'Soma', media: 'Média', min: 'Mínimo', max: 'Máximo', contagem: 'Registros' }[res.agregacao];
      const medNome = res.medida ? `${aggNome.toLowerCase()} de ${res.medida}` : 'quantidade de registros';
      $('x-titulo').textContent = `${medNome.charAt(0).toUpperCase() + medNome.slice(1)} por ${res.dimensao}${res.segmento ? ` e ${res.segmento}` : ''}`;
      const empilhar = !!res.segmento && (res.agregacao === 'soma' || res.agregacao === 'contagem');
      if (res.tipo === 'tempo') G.desenhar(el, (res.series.length > 1 && empilhar ? G.barras({ rotulos: res.rotulos, series: res.series, empilhado: true, horizontal: false, arquivo: 'evolucao' }) : G.linha({ rotulos: res.rotulos, series: res.series, area: res.series.length === 1, arquivo: 'evolucao' })));
      else G.desenhar(el, G.barras({ rotulos: res.rotulos, series: res.series, empilhado: empilhar, arquivo: 'comparacao' }));
      info(`${n0(res.considerados)} registros considerados · ${n0(res.grupos)} grupos${res.omitidos ? ` · ${n0(res.omitidos)} grupos menores fora do gráfico` : ''}`);
      const tot = res.rotulos.map((_, i) => res.series.reduce((s, se) => s + (se.valores[i] || 0), 0));
      if (res.tipo === 'tempo' && tot.length >= 2) {
        const iMax = tot.indexOf(Math.max(...tot)), iMin = tot.indexOf(Math.min(...tot));
        leitura = `Maior valor em ${res.rotulos[iMax]} (${fmt(tot[iMax])}) e menor em ${res.rotulos[iMin]} (${fmt(tot[iMin])}).`;
        if (tot.length >= 3 && tot[1]) leitura += ` Do segundo ao penúltimo período, a variação foi de ${pct(tot[tot.length - 2] / tot[1] - 1)}. O primeiro e o último períodos podem estar incompletos.`;
      } else if (tot.length && (res.agregacao === 'soma' || res.agregacao === 'contagem') && res.totalGeral) {
        const top3 = tot.slice(0, 3).reduce((s, v) => s + v, 0);
        leitura = `"${res.rotulos[0]}" lidera com ${pct(tot[0] / res.totalGeral)} do total.${tot.length > 3 ? ` Os 3 primeiros somam ${pct(top3 / res.totalGeral)}.` : ''}`;
      } else if (tot.length) leitura = `Maior ${aggNome.toLowerCase()}: "${res.rotulos[0]}" (${fmt(tot[0])}). Médias de grupos pequenos podem variar muito; confira a quantidade de registros de cada grupo.`;
      const cols = [{ k: 'rot', r: res.dimensao }].concat(res.series.map((s, j) => ({ k: 'v' + j, r: s.nome, n: true, f: fmt })));
      tabela('tab-explorar', res.rotulos.map((rot, i) => { const o = { rot }; res.series.forEach((s, j) => { o['v' + j] = s.valores[i]; }); return o; }), cols);
    }
    $('x-leitura').textContent = leitura;
  }

  /* ================= descobertas ================= */
  function graficoDescoberta(g) {
    if (!g) return null;
    switch (g.tipo) {
      case 'linha': return G.linha({ rotulos: g.rotulos, valores: g.valores, nome: g.titulo, tendencia: g.tendencia, parciais: g.parciais, area: true });
      case 'pareto': return G.pareto(g);
      case 'barras': return G.barras({ rotulos: g.rotulos, valores: g.valores, nome: g.titulo, horizontal: g.horizontal, formato: g.formato, max100: g.formato === '%', referencia: g.referencia, rotuloReferencia: 'Média geral' });
      case 'histograma': return G.histograma(g);
      case 'dispersao': return G.dispersao(g);
      case 'qualidade': return G.qualidade(g);
      default: return null;
    }
  }
  function renderDescobertas() {
    const ds = st.resumo.descobertas;
    const tipos = ['todas'].concat([...new Set(ds.map((d) => d.tipo))]);
    $('filtro-desc').innerHTML = tipos.map((t) => `<button type="button" class="chip" aria-pressed="${t === st.tipoDesc}" data-t="${t}">${t === 'todas' ? `Todas (${ds.length})` : `${ROTULO_DESC[t] || t} (${ds.filter((d) => d.tipo === t).length})`}</button>`).join('');
    $('filtro-desc').querySelectorAll('.chip').forEach((b) => b.addEventListener('click', () => { st.tipoDesc = b.dataset.t; renderDescobertas(); }));
    const lista = ds.filter((d) => st.tipoDesc === 'todas' || d.tipo === st.tipoDesc);
    $('lista-descobertas').innerHTML = lista.map((d) => `<article class="descoberta ${d.grafico && d.grafico.tipo === 'linha' ? 'largo' : ''}">
      <div class="topo"><span class="selo ${d.nivel}">${NIVEL[d.nivel]}</span><span class="categoria">${ROTULO_DESC[d.tipo] || d.tipo}</span></div>
      <h3>${esc(d.titulo)}</h3><p>${esc(d.texto)}</p>
      ${d.grafico ? `<div class="grafico" id="g-${d.id}"></div>` : ''}
      <div class="por-que"><b>Por que importa:</b> ${esc(d.porque)}</div>
      <div class="acao"><b>Próximo passo:</b> ${esc(d.acao)}</div></article>`).join('') || '<p class="nota">Nenhuma descoberta nesta categoria.</p>';
    lista.forEach((d) => { const g = graficoDescoberta(d.grafico); if (g) G.desenhar($('g-' + d.id), g); });
  }

  /* ================= conclusão ================= */
  function chaveNotas() { return 'datalume-notas-' + st.nome + '-' + (st.resumo ? st.resumo.linhasLidas : ''); }
  function renderConclusao() {
    const r = st.resumo, q = r.qualidade;
    const ctxTxt = $('contexto').value.trim();
    const cd = colunaData();
    const tiposTxt = Object.entries(r.tipos).map(([t, v]) => `${v} ${TIPOS[t].toLowerCase()}`).join(', ');
    const probs = r.problemas.filter((p) => p.antes > 0 && p.id !== 'vazios').sort((a, b) => b.antes - a.antes).slice(0, 3);
    const naoQual = r.descobertas.filter((d) => d.tipo !== 'qualidade');
    const qual = r.descobertas.filter((d) => d.tipo === 'qualidade' && d.nivel === 'atencao');
    const destaques = naoQual.slice(0, 5);
    const acoes = [];
    r.descobertas.forEach((d) => {
      if (!d.acao || /^Nenhuma ação/.test(d.acao) || (d.grafico && d.grafico.tipo === 'qualidade') || acoes.some((a) => a.acao === d.acao) || acoes.length >= 6) return;
      acoes.push(d);
    });
    const aplicadas = r.regras.filter((x) => x.registros > 0).sort((a, b) => b.registros - a.registros);
    const hoje = new Date().toLocaleDateString('pt-BR');
    $('relatorio').innerHTML = `
      <h3>Resumo executivo</h3>
      <p class="rel-meta">Arquivo: ${esc(st.nome)} · análise de ${hoje}${ctxTxt ? ` · Contexto: ${esc(ctxTxt)}` : ''}</p>
      <p>A base tem <b>${n0(r.linhasLidas)} registros</b> e <b>${n0(r.nColunas)} colunas</b> (${esc(tiposTxt)}).${cd ? ` Os registros vão de ${dataBR(cd.min)} a ${dataBR(cd.max)}.` : ''}</p>
      <p>${probs.length ? `O diagnóstico encontrou principalmente: ${probs.map((p) => `${minusc1(p.nome)} (${n0(p.antes)})`).join('; ')}.` : 'O diagnóstico não encontrou problemas relevantes.'}
        Depois do tratamento, o índice de qualidade passou de <b>${n0(q.antes.geral)}</b> para <b>${n0(q.depois.geral)}</b> de 100, ou seja: <b>${esc(q.veredito.texto.toLowerCase())}</b>.
        ${r.removidas ? `${n0(r.removidas)} linhas duplicadas foram removidas` : 'Nenhum registro foi excluído'}, e ${n0(r.sinalizadas)} registros (${pct(r.sinalizadas / r.linhasLidas)}) ficaram sinalizados para validação.</p>
      ${destaques.length ? `<p>Os principais sinais nos dados são: ${destaques.slice(0, 3).map((d) => esc(d.titulo.charAt(0).toLowerCase() + d.titulo.slice(1))).join('; ')}.</p>` : ''}
      <h3>Confiabilidade dos dados</h3>
      <ul>${DIM.map(([k, nome]) => `<li><b>${nome}:</b> ${n0(q.antes[k])} → ${n0(q.depois[k])}</li>`).join('')}</ul>
      ${aplicadas.length ? `<p>Tratamentos aplicados: ${aplicadas.slice(0, 6).map((x) => `${minusc1(x.nome)} (${n0(x.registros)} registros)`).join('; ')}.</p>` : ''}
      ${qual.length ? `<p>Pontos de atenção de qualidade: ${qual.slice(0, 4).map((d) => esc(d.titulo)).join('; ')}.</p>` : ''}
      <h3>Principais descobertas</h3>
      ${destaques.length ? `<ol>${destaques.map((d) => `<li><b>${esc(d.titulo)}.</b> ${esc(d.texto)} <span class="selo ${d.nivel}">${NIVEL[d.nivel]}</span></li>`).join('')}</ol>` : '<p>Não foram encontrados padrões fortes de tendência, concentração ou relação. Use a exploração para perguntas específicas.</p>'}
      <h3>Recomendações</h3>
      ${acoes.length ? `<ol>${acoes.map((a) => `<li><b>${esc(a.titulo)}:</b> ${esc(minusc1(a.acao))}</li>`).join('')}</ol>` : '<p>Nenhuma ação crítica identificada. Os dados podem ser usados como estão.</p>'}
      <h3>Limitações e cuidados</h3>
      <ul>
        <li>Os tipos das colunas e as relações entre elas foram inferidos automaticamente. Confira a classificação na Visão geral.</li>
        <li>Os registros sinalizados foram mantidos. Os números podem mudar depois que eles forem validados na origem.</li>
        <li>Correlações e diferenças entre grupos indicam associação, não causa.</li>
        <li>As interpretações dependem do contexto do negócio. As marcadas como hipótese precisam de confirmação.</li>
      </ul>
      <div id="rel-notas"></div>`;
    let salvo = '';
    try { salvo = localStorage.getItem(chaveNotas()) || ''; } catch (e) { /* noop */ }
    $('notas').value = salvo;
    atualizarNotas();
    $('ia-saida').classList.add('oculto'); $('ia-cartao').classList.remove('com-saida');
  }
  function atualizarNotas() {
    const t = $('notas').value.trim();
    $('rel-notas').innerHTML = t ? `<h3>Observações do analista</h3>${t.split(/\n+/).map((l) => `<p>${esc(l)}</p>`).join('')}` : '';
  }
  $('notas').addEventListener('input', () => { try { localStorage.setItem(chaveNotas(), $('notas').value); } catch (e) { /* noop */ } atualizarNotas(); });
  $('contexto').addEventListener('change', () => { if (st.resumo) renderConclusao(); });
  $('btn-imprimir').addEventListener('click', () => window.print());
  $('btn-relatorio-html').addEventListener('click', () => {
    const r = st.resumo;
    const ia = $('ia-saida').classList.contains('oculto') ? '' : `<h3>Narrativa gerada por IA</h3>${$('ia-saida').innerHTML}`;
    const desc = r.descobertas.map((d) => `<li><b>[${NIVEL[d.nivel]}] ${esc(d.titulo)}.</b> ${esc(d.texto)}<br><i>Por que importa:</i> ${esc(d.porque)} <i>Próximo passo:</i> ${esc(d.acao)}</li>`).join('');
    const regras = r.regras.filter((x) => x.registros > 0).map((x) => `<tr><td>${x.id}</td><td>${esc(x.nome)}</td><td>${esc(x.tratamento)}</td><td>${esc(x.motivo)}</td><td style="text-align:right">${n0(x.registros)}</td></tr>`).join('');
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relatório Datalume · ${esc(st.nome)}</title>
      <style>body{font-family:Segoe UI,system-ui,sans-serif;max-width:900px;margin:32px auto;padding:0 18px;color:#0f172a;line-height:1.55}h1{font-size:1.6rem}h3{margin-top:26px}table{border-collapse:collapse;width:100%;font-size:.9rem}td,th{border-bottom:1px solid #e2e8f0;padding:6px 8px;text-align:left;vertical-align:top}.selo{font-size:.7rem;font-weight:700;text-transform:uppercase;padding:1px 6px;border-radius:4px;background:#eff6ff;color:#2563eb}.rel-meta{color:#64748b}li{margin-bottom:8px}</style></head>
      <body><h1>Relatório de análise · ${esc(st.nome)}</h1>${$('relatorio').innerHTML}${ia}<h3>Regras de tratamento aplicadas</h3><table><tr><th>Regra</th><th>Problema</th><th>Tratamento</th><th>Justificativa</th><th>Registros</th></tr>${regras}</table>
      <h3>Todas as descobertas</h3><ol>${desc}</ol><p class="rel-meta">Gerado pelo Datalume em ${new Date().toLocaleString('pt-BR')}.</p></body></html>`;
    baixar(html, `relatorio_${st.nome.replace(/\.[^.]+$/, '')}.html`, 'text/html;charset=utf-8');
  });

  /* ================= IA opcional ================= */
  $('ia-config-btn').addEventListener('click', () => $('ia-config').classList.toggle('oculto'));
  function modoIA() {
    const direto = $('ia-modo').value === 'direto';
    document.querySelectorAll('.ia-direto').forEach((e) => e.classList.toggle('oculto', !direto));
    $('ia-endpoint-c').classList.toggle('oculto', direto);
  }
  $('ia-modo').addEventListener('change', modoIA); modoIA();
  $('ia-gerar').addEventListener('click', async () => {
    const saida = $('ia-saida');
    saida.classList.remove('oculto'); saida.innerHTML = '<p class="nota">Gerando a narrativa a partir do resumo estatístico...</p>';
    $('ia-gerar').disabled = true;
    try {
      const txt = await IA.gerar(st.resumo, $('contexto').value.trim(), { modo: $('ia-modo').value, endpoint: $('ia-endpoint').value.trim(), base: $('ia-base').value.trim(), modelo: $('ia-modelo').value.trim(), chave: $('ia-chave').value.trim() });
      saida.innerHTML = IA.markdownSeguro(txt) + '<p class="nota">Texto gerado por IA a partir do resumo da análise. Confira os números com as etapas anteriores.</p>';
      $('ia-cartao').classList.add('com-saida');
    } catch (e) {
      saida.innerHTML = `<p class="alerta erro" style="margin:0">${esc(e.message || String(e))}</p>`;
      $('ia-config').classList.remove('oculto');
    } finally { $('ia-gerar').disabled = false; }
  });

  /* ================= dados de exemplo ================= */
  function gerarExemplo() {
    let s = 20260706;
    const rnd = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const pick = (arr, pesos) => { if (!pesos) return arr[Math.floor(rnd() * arr.length)]; let x = rnd() * pesos.reduce((a, b) => a + b, 0); for (let i = 0; i < arr.length; i++) { x -= pesos[i]; if (x <= 0) return arr[i]; } return arr[arr.length - 1]; };
    const br = (v) => v.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const cats = { Eletrônicos: ['Fone Bluetooth', 'Carregador Turbo', 'Smartwatch', 'Caixa de Som', 'Teclado sem fio', 'Mouse Gamer', 'Monitor 24 pol', 'Webcam HD'],
      Casa: ['Jogo de Panelas', 'Luminária LED', 'Aspirador Portátil', 'Cafeteira', 'Liquidificador', 'Tapete', 'Organizador'],
      Moda: ['Tênis Casual', 'Mochila', 'Jaqueta', 'Relógio', 'Óculos de Sol', 'Camiseta Básica'],
      Esporte: ['Bicicleta Aro 29', 'Halteres 5kg', 'Tapete de Yoga', 'Garrafa Térmica', 'Bola de Futebol'],
      Livros: ['Romance', 'Gestão de Projetos', 'Ciência de Dados', 'Biografia', 'Infantil'] };
    const prods = [];
    Object.entries(cats).forEach(([c, lista]) => lista.forEach((p) => prods.push({ cod: 1000 + prods.length, nome: p, cat: c, preco: { Eletrônicos: 180, Casa: 140, Moda: 120, Esporte: 160, Livros: 55 }[c] * (0.4 + rnd() * 2.2) })));
    const variantes = { Eletrônicos: ['eletronicos', 'ELETRÔNICOS', 'Eletronicos '], Casa: ['casa', 'CASA'], Moda: ['moda '], Esporte: ['esporte'], Livros: ['livros'] };
    const regioes = ['Sudeste', 'Sul', 'Nordeste', 'Centro-Oeste', 'Norte'], pReg = [44, 20, 20, 9, 7];
    const linhas = ['id_pedido;data_pedido;cod_produto;produto;categoria;regiao;canal;vendedor;quantidade;preco_unitario;valor_total;desconto_pct;status;avaliacao;observacao'];
    const N = 30000;
    for (let i = 0; i < N; i++) {
      const m = Math.floor(rnd() * 24);
      const ano = 2024 + Math.floor(m / 12), mes = (m % 12) + 1;
      const peso = 1 + m * 0.025 + (mes >= 11 ? 0.5 : 0);
      if (rnd() > peso / 2.2) { i--; continue; }
      const dia = 1 + Math.floor(rnd() * 28);
      const p = prods[Math.floor(Math.pow(rnd(), 1.7) * prods.length)];
      const canal = pick(['Site', 'Loja', 'App', 'Marketplace'], [38, 30, 22, 10]);
      const q = 1 + Math.floor(Math.pow(rnd(), 2.2) * 6);
      const preco = Math.round(p.preco * (canal === 'Marketplace' ? 0.92 : 1) * 100) / 100;
      let total = br(q * preco), qtd = String(q), precoTxt = br(preco), data = `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/${ano}`;
      let cat = p.cat, reg = pick(regioes, pReg), nome = p.nome, status = pick(['Entregue', 'Cancelado', 'Devolvido', 'Em trânsito'], [82, 7, 5, 6]);
      let aval = status === 'Entregue' ? String(pick([1, 2, 3, 4, 5], [3, 5, 12, 35, 45])) : 'N/A';
      const r = rnd();
      if (r < 0.08) cat = pick(variantes[cat]);
      else if (r < 0.1) reg = reg.toLowerCase();
      else if (r < 0.105) total = '';
      else if (r < 0.108) total = br(q * preco * 10);
      else if (r < 0.11) status = 'NULL';
      else if (r < 0.1115) qtd = 'dois';
      else if (r < 0.1125) data = '31/02/2025';
      else if (r < 0.1135) nome = nome.toUpperCase() + ' (antigo)';
      else if (r < 0.114) precoTxt = br(preco * 100);
      else if (r < 0.1143) data = `${String(dia).padStart(2, '0')}/${String(mes).padStart(2, '0')}/2031`;
      const obs = rnd() < 0.04 ? pick(['Cliente pediu entrega no período da manhã', 'Embalagem para presente', 'Troca de endereço solicitada após a compra']) : '';
      linhas.push([`PED${String(i + 1).padStart(6, '0')}`, data, p.cod, nome, cat, rnd() < 0.02 ? ` ${reg} ` : reg, canal, `V${String(1 + Math.floor(rnd() * 25)).padStart(2, '0')}`, qtd, precoTxt, total,
        String(pick([0, 0, 0, 5, 10, 15])), status, aval, obs].join(';'));
    }
    for (let d = 0; d < 60; d++) linhas.push(linhas[1 + Math.floor(rnd() * N)]);
    return linhas.join('\n');
  }

  if (location.hash && location.hash !== '#inicio') history.replaceState(null, '', '#inicio');
})();
