// Datalume · função de servidor opcional (Netlify Functions).
// Guarda a chave da IA no servidor e repassa só o resumo estatístico ao provedor.
// Variáveis de ambiente: AI_API_KEY (obrigatória), AI_MODEL (obrigatória), AI_BASE_URL (padrão: https://api.openai.com/v1).
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

export default async (req) => {
  if (req.method !== 'POST') return json({ erro: 'Use POST.' }, 405);
  const chave = process.env.AI_API_KEY, modelo = process.env.AI_MODEL;
  if (!chave || !modelo) return json({ erro: 'A IA não está configurada neste servidor.' }, 501);
  const texto = await req.text();
  if (texto.length > 120000) return json({ erro: 'Resumo grande demais.' }, 413);
  let corpo;
  try { corpo = JSON.parse(texto); } catch { return json({ erro: 'JSON inválido.' }, 400); }
  if (!Array.isArray(corpo.mensagens) || corpo.mensagens.length > 4) return json({ erro: 'Formato inválido.' }, 400);
  const base = (process.env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${chave}` },
    body: JSON.stringify({ model: modelo, messages: corpo.mensagens, temperature: 0.2 }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return json({ erro: (j.error && j.error.message) || 'Falha no provedor de IA.' }, 502);
  return json({ texto: j.choices?.[0]?.message?.content || '' });
};
