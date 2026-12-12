const brl = n => n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const $ = id => document.getElementById(id);
let lots = [], cur = null;

async function load() {
  try {
    lots = await (await fetch('/api/lots')).json();
    $('lots').innerHTML = lots.map(l => {
      const off = l.closed || l.available === 0;
      const msg = l.closed ? 'Lote encerrado' : l.available === 0 ? 'Esgotado' : `${l.available} disponíveis`;
      return `<article class="lot ${l.id === 0 ? 'promo' : ''}">
        ${l.id === 0 ? '<span class="tag">Promocional</span>' : ''}
        <h3>${l.name}</h3><div class="price">${brl(l.price)} <small>/ ingresso</small></div>
        <div class="left">${msg}</div>
        <button class="btn" ${off ? 'disabled' : ''} data-id="${l.id}">${off ? 'Indisponível' : 'Comprar'}</button></article>`;
    }).join('');
  } catch { $('lots').innerHTML = '<p>Não foi possível carregar os ingressos. Atualize a página.</p>'; }
}
$('lots').addEventListener('click', e => {
  const b = e.target.closest('button[data-id]'); if (!b) return;
  cur = lots.find(l => l.id === Number(b.dataset.id));
  $('dTitle').textContent = cur.name;
  $('dInfo').textContent = `${brl(cur.price)} por ingresso · 07/03/2027`;
  $('err').textContent = ''; upd(); $('dlg').showModal();
});
function upd() { const q = Math.max(1, Math.min(10, Number($('qtd').value) || 1)); $('total').textContent = 'Total: ' + brl(q * cur.price); }
$('qtd').addEventListener('input', upd);
$('cancelar').onclick = () => $('dlg').close();
$('pagar').onclick = async () => {
  const err = $('err'); err.textContent = '';
  if (!$('maior').checked) return err.textContent = 'Menores de 18 anos não podem entrar no evento.';
  $('pagar').disabled = true; $('pagar').textContent = 'Aguarde…';
  try {
    const r = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: $('nome').value, email: $('email').value, lotId: cur.id, qty: Number($('qtd').value) }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    location.href = d.url;
  } catch (e) { err.textContent = e.message || 'Erro ao iniciar o pagamento.'; $('pagar').disabled = false; $('pagar').textContent = 'Pagar com Mercado Pago'; load(); }
};
load();
