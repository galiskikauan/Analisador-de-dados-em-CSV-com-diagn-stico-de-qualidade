/*
 * Datalume · ai.js — camada de IA OPCIONAL.
 * A análise funciona sem IA. Quando ativada, a IA recebe só o resumo estatístico (nunca as linhas do arquivo)
 * e redige uma narrativa executiva. Os números vêm do motor do Datalume; a IA é instruída a não inventar valores.
 */
var IA = (function () {
  'use strict';
  const SISTEMA = [
    'Você é um analista de dados sênior e escreve para gestores.',
    'Você recebe um resumo estatístico em JSON produzido por uma ferramenta de análise de dados.',
    'Regras obrigatórias:',
    '- Use apenas números e fatos presentes no resumo. Nunca invente valores, causas ou nomes.',
    '- Separe claramente FATO (está nos dados) de HIPÓTESE (interpretação que precisa de validação).',
    '- Considere o contexto informado pelo usuário, mas não trate o contexto como dado comprovado.',
    '- Português do Brasil, tom profissional, direto e natural. Sem emojis.',
    'Estrutura da resposta, em markdown simples (## para títulos e - para listas):',
    '## Resumo executivo (3 a 4 frases)',
    '## Confiabilidade dos dados',
    '## Principais achados',
    '## Riscos e limitações',
    '## Recomendações (3 a 5 ações práticas e priorizadas)',
  ].join('\n');

  function resumir(r, contexto) {
    const col = r.colunas.slice(0, 40).map((c) => {
      const o = { nome: c.nome, tipo: c.tipo, preenchimento: +(c.preenchimento * 100).toFixed(1) };
      if (c.distintos !== null && c.distintos !== undefined) o.distintos = c.distintos;
      if (c.tipo === 'numero' && c.n) Object.assign(o, { media: +c.media.toPrecision(6), mediana: +c.mediana.toPrecision(6), min: c.min, max: c.max, soma: +c.soma.toPrecision(8) });
      if (c.tipo === 'data' && c.n) Object.assign(o, { inicio: c.min, fim: c.max });
      if (c.top) o.principais = c.top.slice(0, 3).map((t) => `${t.valor} (${(t.pct * 100).toFixed(1)}%)`);
      return o;
    });
    return {
      contexto: contexto || null,
      arquivo: { linhas: r.linhasLidas, linhasAposTratamento: r.linhasFinais, colunas: r.nColunas },
      qualidade: { antes: arred(r.qualidade.antes), depois: arred(r.qualidade.depois), veredito: r.qualidade.veredito.texto },
      problemas: r.problemas.filter((p) => p.antes || p.depois).map((p) => ({ problema: p.nome, antes: p.antes, depois: p.depois })),
      regrasAplicadas: r.regras.filter((x) => x.registros > 0).map((x) => ({ regra: x.nome, tratamento: x.tratamento, registros: x.registros })),
      relacoes: r.relacoes, colunas: col, medidasPrincipais: r.medidas, dimensoesPrincipais: r.dimensoes,
      descobertas: r.descobertas.map((d) => ({ nivel: d.nivel, titulo: d.titulo, detalhe: d.texto })),
    };
  }
  function arred(q) { const o = {}; for (const k in q) o[k] = +q[k].toFixed(1); return o; }

  async function gerar(resumo, contexto, cfg) {
    const dados = resumir(resumo, contexto);
    const mensagens = [
      { role: 'system', content: SISTEMA },
      { role: 'user', content: `Contexto informado pelo usuário: ${contexto || '(não informado)'}\n\nResumo da análise (JSON):\n${JSON.stringify(dados)}` },
    ];
    let resp, corpo;
    if (cfg.modo === 'direto') {
      if (!cfg.chave || !cfg.modelo) throw new Error('Informe o modelo e a chave de API.');
      resp = await fetch(cfg.base.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.chave}` },
        body: JSON.stringify({ model: cfg.modelo, messages: mensagens, temperature: 0.2 }),
      });
      corpo = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error((corpo.error && corpo.error.message) || `O provedor respondeu com erro ${resp.status}.`);
      return (corpo.choices && corpo.choices[0] && corpo.choices[0].message && corpo.choices[0].message.content) || '';
    }
    resp = await fetch(cfg.endpoint || '/api/insights', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mensagens }) });
    corpo = await resp.json().catch(() => ({}));
    if (resp.status === 404) throw new Error('Este site não tem o serviço de IA publicado. Use o modo "Minha chave" ou publique a função do servidor (veja o README).');
    if (!resp.ok) throw new Error(corpo.erro || `O servidor respondeu com erro ${resp.status}.`);
    return corpo.texto || '';
  }

  function markdownSeguro(txt) {
    const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
    const out = []; let lista = false;
    for (const bruta of String(txt).split(/\r?\n/)) {
      const l = bruta.trim();
      const item = /^[-*•]\s+(.*)$/.exec(l) || /^\d+[.)]\s+(.*)$/.exec(l);
      if (item) { if (!lista) { out.push('<ul>'); lista = true; } out.push(`<li>${inline(item[1])}</li>`); continue; }
      if (lista) { out.push('</ul>'); lista = false; }
      if (!l) continue;
      const h = /^#{1,4}\s+(.*)$/.exec(l);
      out.push(h ? `<h4>${inline(h[1])}</h4>` : `<p>${inline(l)}</p>`);
    }
    if (lista) out.push('</ul>');
    return out.join('');
  }

  return { gerar, markdownSeguro, resumir };
})();
