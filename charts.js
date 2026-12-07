/*
 * Datalume · charts.js
 * Camada de gráficos responsivos sobre o Plotly.
 * Cada gráfico é registrado com uma função "construtora" que recebe a largura disponível e devolve
 * dados + layout. Quando o contêiner muda de tamanho, o gráfico é reconstruído: rótulos são encurtados,
 * barras viram horizontais e a altura se ajusta ao número de categorias.
 */
var Graficos = (function () {
  'use strict';
  const registros = new Map();
  const fila = new Set();
  let agendado = null;

  const nfCache = {};
  const nf = (c) => (nfCache[c] = nfCache[c] || new Intl.NumberFormat('pt-BR', { maximumFractionDigits: c, minimumFractionDigits: 0 }));
  function formatar(v, formato) {
    if (v === null || v === undefined || !Number.isFinite(v)) return '-';
    if (formato === '%') return nf(1).format(v) + '%';
    const a = Math.abs(v);
    return nf(a >= 100 ? 0 : a >= 1 ? 2 : 4).format(v);
  }
  function escala(valores) {
    let m = 0;
    for (const v of valores) if (Number.isFinite(v) && Math.abs(v) > m) m = Math.abs(v);
    if (m >= 1e9) return { fator: 1e9, sufixo: ' bi' };
    if (m >= 1e6) return { fator: 1e6, sufixo: ' mi' };
    if (m >= 1e4) return { fator: 1e3, sufixo: ' mil' };
    return { fator: 1, sufixo: '' };
  }
  function truncar(s, n) { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

  function tema() {
    const cs = getComputedStyle(document.documentElement);
    const g = (v) => cs.getPropertyValue(v).trim();
    return { texto: g('--texto'), suave: g('--suave'), grade: g('--grade'), primaria: g('--primaria'), alerta: g('--perigo'), ok: g('--ok'), aviso: g('--aviso'),
      paleta: g('--paleta').split(',').map((s) => s.trim()).filter(Boolean) };
  }

  const obs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entradas) => {
    for (const en of entradas) {
      const el = en.target, w = Math.round(en.contentRect.width);
      if (!w || (el._largura && Math.abs(el._largura - w) < 12)) continue;
      fila.add(el);
    }
    if (fila.size && !agendado) agendado = setTimeout(() => { agendado = null; const l = [...fila]; fila.clear(); l.forEach(desenharAgora); }, 100);
  }) : null;

  function desenhar(el, construtor) {
    if (!el) return;
    registros.set(el, construtor);
    if (obs) obs.observe(el);
    desenharAgora(el);
  }

  function desenharAgora(el) {
    const construtor = registros.get(el);
    if (!construtor) return;
    if (!window.Plotly) { el.innerHTML = '<p class="grafico-vazio">Biblioteca de gráficos não carregada.</p>'; return; }
    const w = el.clientWidth;
    if (!w) { el._pendente = true; return; }
    const t = tema();
    const ctx = { largura: w, estreito: w < 480, compacto: w < 760, tema: t };
    let spec;
    try { spec = construtor(ctx); } catch (e) { console.error(e); spec = null; }
    if (!spec || !spec.dados || !spec.dados.length) {
      try { Plotly.purge(el); } catch (e) { /* noop */ }
      el.style.height = 'auto';
      el.innerHTML = `<p class="grafico-vazio">${spec && spec.vazio ? spec.vazio : 'Sem dados para exibir.'}</p>`;
      el._largura = w; el._pendente = false;
      return;
    }
    if (el.querySelector('.grafico-vazio')) el.innerHTML = '';
    const altura = Math.round(spec.altura || 320);
    el.style.height = altura + 'px';
    const temLegenda = spec.dados.length > 1 && spec.legenda !== false;
    const eixo = { gridcolor: t.grade, zerolinecolor: t.grade, linecolor: t.grade, automargin: true, tickfont: { color: t.suave }, title: { font: { color: t.suave, size: 12 } } };
    const layout = Object.assign({
      autosize: true, height: altura,
      margin: { l: 8, r: 12, t: temLegenda ? 34 : 10, b: 8, pad: 2 },
      font: { family: 'Inter, "Segoe UI", system-ui, -apple-system, sans-serif', size: ctx.estreito ? 11 : 12, color: t.texto },
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', separators: ',.', colorway: t.paleta,
      showlegend: temLegenda, legend: { orientation: 'h', x: 0, xanchor: 'left', y: 1.02, yanchor: 'bottom', font: { size: 11, color: t.suave } },
      hoverlabel: { font: { family: 'Inter, "Segoe UI", system-ui, sans-serif' } }, bargap: 0.25,
    }, spec.layout || {});
    layout.xaxis = Object.assign({}, eixo, (spec.layout || {}).xaxis || {});
    layout.yaxis = Object.assign({}, eixo, (spec.layout || {}).yaxis || {});
    if ((spec.layout || {}).yaxis2) layout.yaxis2 = Object.assign({}, eixo, { gridcolor: 'rgba(0,0,0,0)' }, spec.layout.yaxis2);
    const config = { responsive: true, displaylogo: false, displayModeBar: 'hover',
      modeBarButtonsToRemove: ['select2d', 'lasso2d', 'autoScale2d', 'toggleSpikelines', 'hoverCompareCartesian', 'hoverClosestCartesian'],
      toImageButtonOptions: { format: 'png', filename: spec.arquivo || 'datalume-grafico', scale: 2 } };
    Plotly.react(el, spec.dados, layout, config);
    el._largura = w; el._pendente = false;
  }

  function atualizarVisiveis(raiz) {
    for (const el of registros.keys()) {
      if (!document.body.contains(el)) { registros.delete(el); if (obs) obs.unobserve(el); continue; }
      if (raiz && !raiz.contains(el)) continue;
      if (el.offsetParent === null) continue;
      if (el._pendente || !el._largura || Math.abs(el._largura - el.clientWidth) >= 12) desenharAgora(el);
    }
  }
  function redesenharTodos() { for (const el of registros.keys()) if (el.offsetParent !== null) desenharAgora(el); else el._pendente = true; }

  /* ---------------- construtores ---------------- */
  function barras(o) {
    return (ctx) => {
      const rot = o.rotulos || [];
      const series = o.series || [{ nome: o.nome || '', valores: o.valores || [] }];
      if (!rot.length) return { vazio: o.vazio };
      const maxLen = rot.reduce((m, r) => Math.max(m, String(r).length), 0);
      const horizontal = o.horizontal === true || (o.horizontal !== false && (rot.length > 7 || ctx.compacto || maxLen > 12));
      const lim = ctx.estreito ? 18 : ctx.compacto ? 26 : 38;
      const todos = series.flatMap((s) => s.valores);
      const esc = o.formato === '%' ? { fator: 1, sufixo: '' } : escala(todos);
      const pal = ctx.tema.paleta;
      const dados = series.map((s, j) => {
        const vals = s.valores.map((v) => (v === null || v === undefined ? null : v / esc.fator));
        const custom = rot.map((r, i) => [String(r), formatar(s.valores[i], o.formato)]);
        let cor = o.cores ? o.cores : s.cor || (series.length === 1 ? ctx.tema.primaria : s.nome === 'Outros' ? ctx.tema.suave : pal[j % pal.length]);
        if (series.length === 1 && !o.cores && rot.some((r) => /^Outros \(/.test(String(r)))) cor = rot.map((r) => (/^Outros \(/.test(String(r)) ? ctx.tema.suave : cor));
        const t = { type: 'bar', name: s.nome, marker: { color: cor }, customdata: custom,
          hovertemplate: `%{customdata[0]}<br>${s.nome ? s.nome + ': ' : ''}<b>%{customdata[1]}</b><extra></extra>` };
        const labels = rot.map((r) => truncar(r, lim));
        if (horizontal) Object.assign(t, { orientation: 'h', y: labels, x: vals });
        else Object.assign(t, { x: labels, y: vals });
        return t;
      });
      const eixoValor = { ticksuffix: esc.sufixo || (o.formato === '%' ? '%' : ''), title: { text: o.tituloValor || '' }, rangemode: 'tozero' };
      if (o.formato === '%' && o.max100) { eixoValor.range = [0, 102]; eixoValor.dtick = 20; }
      const eixoCat = { type: 'category', categoryorder: 'array', categoryarray: rot.map((r) => truncar(r, lim)), tickangle: horizontal ? 0 : 'auto' };
      if (horizontal) eixoCat.autorange = 'reversed';
      const layout = { barmode: o.empilhado ? 'stack' : 'group', xaxis: horizontal ? eixoValor : eixoCat, yaxis: horizontal ? eixoCat : eixoValor };
      if (o.referencia !== undefined && Number.isFinite(o.referencia)) {
        const r = o.referencia / esc.fator;
        layout.shapes = [horizontal
          ? { type: 'line', x0: r, x1: r, yref: 'paper', y0: 0, y1: 1, line: { color: ctx.tema.aviso, dash: 'dash', width: 2 } }
          : { type: 'line', y0: r, y1: r, xref: 'paper', x0: 0, x1: 1, line: { color: ctx.tema.aviso, dash: 'dash', width: 2 } }];
        layout.annotations = [{ text: `${o.rotuloReferencia || 'Referência'}: ${formatar(o.referencia, o.formato)}`, showarrow: false, xref: horizontal ? 'x' : 'paper', yref: horizontal ? 'paper' : 'y',
          x: horizontal ? r : 1, y: horizontal ? 1.06 : r, xanchor: horizontal ? 'left' : 'right', yanchor: 'bottom', font: { size: 11, color: ctx.tema.aviso } }];
      }
      const porBarra = (ctx.estreito ? 22 : 26) * (o.empilhado ? 1 : Math.max(1, series.length * 0.75));
      const altura = horizontal ? Math.min(1400, Math.max(200, rot.length * porBarra + 70)) : (ctx.estreito ? 280 : 340);
      return { dados, layout, altura, arquivo: o.arquivo };
    };
  }

  function linha(o) {
    return (ctx) => {
      const rot = o.rotulos || [];
      if (!rot.length) return { vazio: o.vazio };
      const series = o.series || [{ nome: o.nome || '', valores: o.valores || [] }];
      const todos = series.flatMap((s) => s.valores).concat((o.tendencia || []).map((t) => t.valor));
      const esc = o.formato === '%' ? { fator: 1, sufixo: '' } : escala(todos);
      const pal = ctx.tema.paleta;
      const dados = series.map((s, j) => ({
        type: 'scatter', mode: rot.length > 40 ? 'lines' : 'lines+markers', name: s.nome, x: rot, y: s.valores.map((v) => (v === null ? null : v / esc.fator)),
        line: { color: series.length === 1 ? ctx.tema.primaria : pal[j % pal.length], width: 2.5, shape: 'linear' }, marker: { size: 6 },
        fill: series.length === 1 && o.area ? 'tozeroy' : 'none', fillcolor: 'rgba(37,99,235,0.08)',
        customdata: s.valores.map((v) => formatar(v, o.formato)), hovertemplate: `%{x}<br>${s.nome ? s.nome + ': ' : ''}<b>%{customdata}</b><extra></extra>`,
      }));
      if (o.tendencia && o.tendencia.length) dados.push({ type: 'scatter', mode: 'lines', name: 'Tendência', x: o.tendencia.map((t) => t.rotulo), y: o.tendencia.map((t) => t.valor / esc.fator),
        line: { color: ctx.tema.aviso, dash: 'dash', width: 2 }, hoverinfo: 'skip' });
      const layout = { xaxis: { type: 'category', tickangle: 'auto', nticks: ctx.estreito ? 6 : 14 }, yaxis: { ticksuffix: esc.sufixo || (o.formato === '%' ? '%' : ''), rangemode: o.zero === false ? 'normal' : 'tozero' } };
      if (o.parciais && o.parciais.length) {
        layout.shapes = o.parciais.map((p) => ({ type: 'rect', xref: 'x', yref: 'paper', x0: rot.indexOf(p) - 0.5, x1: rot.indexOf(p) + 0.5, y0: 0, y1: 1, fillcolor: ctx.tema.grade, opacity: 0.5, line: { width: 0 }, layer: 'below' }));
      }
      return { dados, layout, altura: ctx.estreito ? 260 : 330, legenda: dados.length > 1, arquivo: o.arquivo };
    };
  }

  function pareto(o) {
    return (ctx) => {
      const n = ctx.estreito ? Math.min(8, o.rotulos.length) : ctx.compacto ? Math.min(12, o.rotulos.length) : o.rotulos.length;
      const rot = o.rotulos.slice(0, n), val = o.valores.slice(0, n), acc = o.acumulado.slice(0, n);
      if (!rot.length) return null;
      const esc = escala(val);
      const lim = ctx.estreito ? 10 : 16;
      const labels = rot.map((r) => truncar(r, lim));
      return {
        dados: [
          { type: 'bar', name: o.titulo || 'Valor', x: labels, y: val.map((v) => v / esc.fator), marker: { color: ctx.tema.primaria },
            customdata: rot.map((r, i) => [r, formatar(val[i])]), hovertemplate: '%{customdata[0]}<br><b>%{customdata[1]}</b><extra></extra>' },
          { type: 'scatter', mode: 'lines+markers', name: '% acumulado', x: labels, y: acc, yaxis: 'y2', line: { color: ctx.tema.aviso, width: 2 }, marker: { size: 5 },
            hovertemplate: '%{y:.1f}% acumulado<extra></extra>' },
        ],
        layout: { xaxis: { type: 'category', categoryorder: 'array', categoryarray: labels, tickangle: ctx.estreito ? -60 : -35 }, yaxis: { ticksuffix: esc.sufixo, rangemode: 'tozero' },
          yaxis2: { overlaying: 'y', side: 'right', range: [0, 105], ticksuffix: '%', showgrid: false } },
        altura: ctx.estreito ? 300 : 360, arquivo: o.arquivo,
      };
    };
  }

  function histograma(o) {
    return (ctx) => {
      if (!o || !o.contagens || !o.contagens.length) return null;
      const b = o.bordas;
      const x = o.contagens.map((_, i) => (b[i] + b[i + 1]) / 2);
      const largura = b[1] - b[0];
      const esc = escala(b);
      const nota = [];
      if (o.abaixo) nota.push(`${formatar(o.abaixo)} abaixo`);
      if (o.acima) nota.push(`${formatar(o.acima)} acima`);
      return {
        dados: [{ type: 'bar', x: x.map((v) => v / esc.fator), y: o.contagens, width: (largura / esc.fator) * 0.95, marker: { color: ctx.tema.primaria },
          customdata: o.contagens.map((c, i) => [formatar(b[i]), formatar(b[i + 1]), formatar(c)]),
          hovertemplate: 'De %{customdata[0]} a %{customdata[1]}<br><b>%{customdata[2]}</b> registros<extra></extra>' }],
        layout: { bargap: 0.02, xaxis: { ticksuffix: esc.sufixo, title: { text: (o.coluna || '') + (nota.length ? ` (fora do gráfico: ${nota.join(', ')})` : '') } }, yaxis: { title: { text: 'Registros' } } },
        altura: ctx.estreito ? 240 : 300, arquivo: o.arquivo,
      };
    };
  }

  function dispersao(o) {
    return (ctx) => {
      if (!o.x || !o.x.length) return null;
      const ex = escala(o.x), ey = escala(o.y);
      return {
        dados: [{ type: o.x.length > 3000 ? 'scattergl' : 'scatter', mode: 'markers', x: o.x.map((v) => v / ex.fator), y: o.y.map((v) => v / ey.fator),
          marker: { color: ctx.tema.primaria, size: ctx.estreito ? 4 : 5, opacity: 0.45 },
          customdata: o.x.map((v, i) => [formatar(v), formatar(o.y[i])]), hovertemplate: `${o.xNome}: %{customdata[0]}<br>${o.yNome}: %{customdata[1]}<extra></extra>` }],
        layout: { xaxis: { title: { text: o.xNome }, ticksuffix: ex.sufixo }, yaxis: { title: { text: o.yNome }, ticksuffix: ey.sufixo } },
        altura: ctx.estreito ? 280 : 360, arquivo: o.arquivo,
      };
    };
  }

  function rosca(o) {
    return (ctx) => {
      if (!o.rotulos || !o.rotulos.length) return null;
      return {
        dados: [{ type: 'pie', hole: 0.58, labels: o.rotulos, values: o.valores, sort: false, textinfo: 'value', textposition: 'inside', insidetextorientation: 'horizontal', textfont: { color: '#fff', size: 13 },
          marker: { colors: o.cores || ctx.tema.paleta, line: { width: 2, color: 'rgba(0,0,0,0)' } }, hovertemplate: '%{label}: <b>%{value}</b> (%{percent})<extra></extra>' }],
        layout: { showlegend: true, legend: { orientation: ctx.estreito ? 'h' : 'v', x: ctx.estreito ? 0 : 1.02, y: ctx.estreito ? -0.05 : 0.5, yanchor: ctx.estreito ? 'top' : 'middle' }, margin: { l: 8, r: 8, t: 8, b: 8 } },
        altura: ctx.estreito ? 300 : 260, legenda: true, arquivo: o.arquivo,
      };
    };
  }

  function qualidade(o) {
    const nomes = [['geral', 'Índice geral'], ['completude', 'Completude'], ['validade', 'Validade'], ['unicidade', 'Unicidade'], ['consistencia', 'Consistência']];
    return barras({ rotulos: nomes.map((n) => n[1]), series: [
      { nome: 'Antes', valores: nomes.map((n) => o.antes[n[0]]), cor: '#94a3b8' },
      { nome: 'Depois', valores: nomes.map((n) => o.depois[n[0]]), cor: '#16a34a' }], formato: '%', horizontal: true, max100: true, arquivo: 'qualidade' });
  }

  return { desenhar, atualizarVisiveis, redesenharTodos, barras, linha, pareto, histograma, dispersao, rosca, qualidade, formatar, truncar };
})();
