const express = require('express');
const fs = require('fs');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const TOKEN = process.env.MP_ACCESS_TOKEN;
const BASE = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const PASS = process.env.ADMIN_PASSWORD || 'irmandade26';
const HOLD = 30 * 60 * 1000; // reserva de 30 min enquanto o pagamento é feito
const DB = 'data.json';

let db = fs.existsSync(DB) ? JSON.parse(fs.readFileSync(DB)) : {
  seq: 0, orders: [],
  lots: [
    { id: 0, name: 'Promocional', total: 30, price: 20, closed: false },
    { id: 1, name: '1º Lote', total: 70, price: 25, closed: false },
    { id: 2, name: '2º Lote', total: 100, price: 30, closed: false },
    { id: 3, name: '3º Lote', total: 120, price: 35, closed: false }
  ]
};
const save = () => fs.writeFileSync(DB, JSON.stringify(db, null, 1));
const qtySum = (f) => db.orders.filter(f).reduce((s, o) => s + o.qty, 0);
const sold = (l) => qtySum(o => o.lotId === l.id && o.status === 'paid');
const held = (l) => qtySum(o => o.lotId === l.id && o.status === 'pending' && Date.now() - o.created < HOLD);
const view = (l) => ({ ...l, sold: sold(l), reserved: held(l), available: Math.max(0, l.total - sold(l) - held(l)) });

const app = express();
app.use(express.json());
app.use(express.static('public'));

// ---------- público ----------
app.get('/api/lots', (_, res) => res.json(db.lots.map(view)));

app.post('/api/checkout', async (req, res) => {
  try {
    const { name, email, lotId, qty } = req.body || {};
    const lot = db.lots.find(l => l.id === Number(lotId));
    const q = Number(qty);
    if (!TOKEN) return res.status(500).json({ error: 'Pagamento ainda não configurado pela equipe.' });
    if (!name || name.trim().length < 3) return res.status(400).json({ error: 'Informe seu nome completo.' });
    if (!/^\S+@\S+\.\S+$/.test(email || '')) return res.status(400).json({ error: 'Informe um e-mail válido.' });
    if (!lot || lot.closed) return res.status(400).json({ error: 'Este lote está encerrado.' });
    if (!Number.isInteger(q) || q < 1 || q > 10) return res.status(400).json({ error: 'Escolha de 1 a 10 ingressos.' });
    if (q > view(lot).available) return res.status(400).json({ error: 'Não há ingressos suficientes neste lote.' });

    const order = { id: crypto.randomBytes(8).toString('hex'), name: name.trim(), email: email.trim(),
      lotId: lot.id, lotName: lot.name, qty: q, price: lot.price, status: 'pending', created: Date.now(), tickets: [] };
    const back = `${BASE}/obrigado.html?order=${order.id}`;
    const pref = {
      items: [{ title: `Ingresso irmandadefestcar - ${lot.name}`, quantity: q, unit_price: lot.price, currency_id: 'BRL' }],
      payer: { name: order.name, email: order.email },
      external_reference: order.id,
      back_urls: { success: back, failure: back, pending: back },
      notification_url: `${BASE}/api/webhook`,
      statement_descriptor: 'IRMANDADEFEST',
      expires: true, expiration_date_to: new Date(Date.now() + HOLD).toISOString()
    };
    if (BASE.startsWith('https')) pref.auto_return = 'approved';
    const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(pref)
    });
    const data = await r.json();
    if (!r.ok || !data.init_point) { console.error('MP erro:', data); return res.status(502).json({ error: 'Não foi possível iniciar o pagamento. Tente novamente.' }); }
    db.orders.push(order); save();
    res.json({ url: data.init_point });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Erro inesperado. Tente novamente.' }); }
});

// confirma um pagamento consultando o Mercado Pago (nunca confia no navegador)
async function confirm(paymentId) {
  const r = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  if (!r.ok) return;
  const p = await r.json();
  const o = db.orders.find(x => x.id === p.external_reference);
  if (!o || o.status === 'paid') return;
  if (p.status === 'approved' && p.currency_id === 'BRL' && Number(p.transaction_amount) >= o.price * o.qty) {
    o.status = 'paid'; o.paymentId = String(p.id); o.paidAt = Date.now();
    for (let i = 0; i < o.qty; i++) o.tickets.push('IFC-' + String(++db.seq).padStart(4, '0'));
    save();
  }
}

app.post('/api/webhook', async (req, res) => {
  res.sendStatus(200);
  try {
    const id = (req.body && req.body.data && req.body.data.id) || req.query['data.id'] || req.query.id;
    const type = (req.body && req.body.type) || req.query.type || req.query.topic;
    if (id && TOKEN && (!type || type === 'payment')) await confirm(id);
  } catch (e) { console.error(e); }
});

app.get('/api/order/:id', async (req, res) => {
  const o = db.orders.find(x => x.id === req.params.id);
  if (!o) return res.status(404).json({ error: 'Pedido não encontrado.' });
  if (o.status !== 'paid' && req.query.payment_id && TOKEN) await confirm(req.query.payment_id);
  res.json({ status: o.status, name: o.name, lot: o.lotName, qty: o.qty, tickets: o.tickets, paidAt: o.paidAt });
});

// ---------- equipe ----------
const sessions = new Set();
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
let fails = 0;
app.post('/api/admin/login', (req, res) => {
  if (fails >= 10) return res.status(429).json({ error: 'Muitas tentativas. Aguarde alguns minutos.' });
  if (!same(String(req.body.password || ''), PASS)) { fails++; setTimeout(() => fails--, 5 * 60 * 1000); return res.status(401).json({ error: 'Senha incorreta.' }); }
  const t = crypto.randomBytes(24).toString('hex'); sessions.add(t); res.json({ token: t });
});
const auth = (req, res, next) => sessions.has(req.get('x-token')) ? next() : res.status(401).json({ error: 'Sessão expirada.' });

app.get('/api/admin/summary', auth, (_, res) => res.json({
  lots: db.lots.map(view),
  orders: db.orders.filter(o => o.status === 'paid').map(o => ({ name: o.name, email: o.email, lot: o.lotName, qty: o.qty, tickets: o.tickets, paidAt: o.paidAt })).reverse()
}));
app.post('/api/admin/lot/:id', auth, (req, res) => {
  const l = db.lots.find(x => x.id === Number(req.params.id));
  if (!l) return res.sendStatus(404);
  const { price, closed } = req.body;
  if (price !== undefined) { if (!(Number(price) > 0)) return res.status(400).json({ error: 'Valor inválido.' }); l.price = Number(price); }
  if (closed !== undefined) l.closed = !!closed;
  save(); res.json(view(l));
});

app.listen(PORT, () => console.log('irmandadefestcar no ar: ' + BASE));
