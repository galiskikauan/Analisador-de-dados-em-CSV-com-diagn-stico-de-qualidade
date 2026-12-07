/* Datalume · worker.js — executa o motor fora da thread da interface. */
importScripts('engine.js');
let ctx = null, partes = null;
let ultimo = 0;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'processar') {
      ctx = null; partes = null;
      const r = await Motor.processar(m.arquivo, m.opcoes, (fase, p) => {
        const agora = performance.now();
        if (agora - ultimo > 120 || p >= 1) { ultimo = agora; self.postMessage({ tipo: 'progresso', fase, p }); }
      }, m.nome);
      ctx = r.ctx; partes = r.partes;
      self.postMessage({ tipo: 'resumo', resumo: r.resumo, temArquivo: !!partes });
    } else if (m.tipo === 'explorar' && ctx) {
      self.postMessage({ tipo: 'explorar', id: m.id, resultado: Motor.explorar(ctx, m.parametros) });
    } else if (m.tipo === 'valores' && ctx) {
      self.postMessage({ tipo: 'valores', id: m.id, valores: Motor.valoresColuna(ctx, m.coluna) });
    } else if (m.tipo === 'arquivo' && partes) {
      self.postMessage({ tipo: 'arquivo', blob: new Blob(['\ufeff', ...partes], { type: 'text/csv;charset=utf-8' }) });
    }
  } catch (err) {
    self.postMessage({ tipo: 'erro', mensagem: err && err.message ? err.message : String(err) });
  }
};
