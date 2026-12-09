/* OG Box counter billing: the Counter tab (take an order, bill it, print it) and the Business / Printing settings panels.
   Mounted by app.js with a small API (toasts, modal, orders, status changes). Printing lives in print.js, the order write in core.js. */
(() => {
  'use strict';
  const LH = window.LH;
  const P = window.LHPrint;
  const $ = (s, r = document) => r.querySelector(s);
  const esc = LH.esc;
  let api = null;
  const S = { cat: 'all', q: '', cart: new Map(), svc: 'dine', tbl: '', n: '', p: '', em: '', nt: '', disc: '', pm: 'cash', tn: '', busy: false, cp: '', cpRes: null, cpKey: '', cpMsg: '' };
  const UPI_QR = encodeURI('PaymentQR/OG Box QR.jpeg');

  /* ---------- Cart ---------- */
  const biz = () => LH.getBiz();
  const gstOf = () => { const b = biz(); return b.gon && b.gr ? { gr: b.gr, gx: b.gx, gs: b.gstin } : { gr: 0, gx: false, gs: '' }; };
  const lines = () => [...S.cart.entries()].filter(([id]) => LH.ITEMS.has(id));
  const totals = () => {
    const g = gstOf();
    const { total: sub } = LH.priceLines(lines());
    return LH.counterTotals(sub, S.cpRes ? S.cpRes.disc : S.disc, g.gr, g.gx);
  };
  const draft = () => ({ it: lines(), svc: S.svc, tbl: S.tbl, n: S.n, p: S.p, em: S.em, nt: S.nt, pm: S.pm, disc: S.cpRes ? 0 : S.disc, cp: S.cpRes ? S.cp : '', tn: S.pm === 'cash' ? S.tn : 0, ...gstOf() });
  const saveCart = () => LH.store.set('cart', { it: [...S.cart.entries()], svc: S.svc, tbl: S.tbl, n: S.n, p: S.p, em: S.em, nt: S.nt, disc: S.disc, pm: S.pm, cp: S.cp });
  function loadCart(c) {
    S.cart = new Map((Array.isArray(c && c.it) ? c.it : []).filter(([id, q]) => LH.ITEMS.has(id) && q >= 1 && q <= 25));
    Object.assign(S, { svc: c && c.svc === 'take' ? 'take' : 'dine', tbl: (c && c.tbl) || '', n: (c && c.n) || '', p: (c && c.p) || '', em: (c && c.em) || '', nt: (c && c.nt) || '', disc: (c && c.disc) || '', pm: c && LH.PAY_MODES.includes(c.pm) ? c.pm : 'cash', tn: '', cp: /^[A-Z0-9]{4,16}$/.test(c && c.cp) ? c.cp : '', cpRes: null, cpKey: '', cpMsg: '' });
  }
  const resetCart = () => { loadCart(null); saveCart(); };
  const add = (id, d = 1) => {
    const q = (S.cart.get(id) || 0) + d;
    if (q <= 0) S.cart.delete(id);
    else if (S.cart.size < 60 || S.cart.has(id)) S.cart.set(id, Math.min(25, q));
    saveCart(); renderCart();
  };

  /* ---------- Markup ---------- */
  function mountTab() {
    $('#tab-counter').innerHTML = `
<div class="ct">
  <div class="ct-menu">
    <div class="ct-bar"><input class="pr-in" id="ctSearch" type="search" placeholder="Search items (F2)" autocomplete="off"><span class="muted" id="ctPrinter"></span></div>
    <div class="ct-cats" id="ctCats"></div>
    <div class="ct-grid" id="ctGrid"></div>
  </div>
  <aside class="ct-cart panel">
    <div class="seg" id="ctSvc"><button type="button" data-v="dine" class="on">Dine-in</button><button type="button" data-v="take">Takeaway</button></div>
    <div class="ct-row" id="ctTblRow"><label>Table<select class="pr-in" id="ctTbl"><option value="">Select</option><optgroup label="Ground floor">${[1, 2, 3, 4, 5].map((n) => `<option value="G${n}">G${n}</option>`).join('')}</optgroup><optgroup label="First floor">${Array.from({ length: 15 }, (_, i) => `<option value="F${i + 1}">F${i + 1}</option>`).join('')}</optgroup></select></label></div>
    <div class="ct-lines" id="ctLines"></div>
    <details class="ct-more"><summary>Customer, note and discount</summary>
      <div class="ct-form">
        <label>Name<input class="pr-in" id="ctN" maxlength="40" placeholder="Walk-in"></label>
        <label>Phone<input class="pr-in" id="ctP" inputmode="tel" maxlength="15"></label>
        <label>Email (invoice copy)<input class="pr-in" id="ctEm" type="email" maxlength="80"></label>
        <label>Note<input class="pr-in" id="ctNt" maxlength="140"></label>
        <label>Discount (₹)<input class="pr-in" id="ctDisc" inputmode="numeric" maxlength="6"></label>
      </div>
    </details>
    <div class="ct-cpn"><input class="pr-in" id="ctCp" maxlength="16" placeholder="Coupon code" autocomplete="off" autocapitalize="characters" aria-label="Coupon code"><span id="ctCpMsg" class="muted" role="status"></span></div>
    <div class="ct-totals" id="ctTotals"></div>
    <div class="seg" id="ctPm"><button type="button" data-v="cash" class="on">Cash</button><button type="button" data-v="upi">UPI</button><button type="button" data-v="card">Card</button></div>
    <div id="ctCash" class="ct-cash"><label>Cash given<input class="pr-in" id="ctTn" inputmode="numeric" maxlength="7" placeholder="Optional"></label><div class="ct-quick" id="ctQuick"></div><div class="ct-change" id="ctChange"></div></div>
    <div class="ct-acts"><button class="btn primary" id="ctCharge">Charge &amp; print (F9)</button><div class="stack row2"><button class="btn ghost sm" id="ctPark">Park bill</button><button class="btn ghost sm" id="ctClear">Clear</button></div></div>
  </aside>
</div>
<div id="ctParked"></div>
<h3 class="sec-title">Recent counter bills <small>reprint, download or void</small></h3>
<div class="table-wrap"><table class="tbl"><thead><tr><th>Bill</th><th>Time</th><th>Items</th><th>Total</th><th>Paid by</th><th>Status</th><th></th></tr></thead><tbody id="ctRecent"></tbody></table></div>`;
  }

  /* ---------- Rendering ---------- */
  function renderGrid() {
    const oos = new Set(LH.getCfg().oos);
    const q = S.q.trim().toLowerCase();
    const cats = LH.MENU.filter((c) => c.items.length);
    $('#ctCats').innerHTML = [['all', 'All'], ...cats.map((c) => [c.id, `${c.icon} ${c.name}`])].map(([id, l]) => `<button type="button" data-cat="${esc(id)}" class="${S.cat === id ? 'on' : ''}">${esc(l)}</button>`).join('');
    const items = cats.filter((c) => S.cat === 'all' || c.id === S.cat).flatMap((c) => c.items).filter((it) => !q || it.name.toLowerCase().includes(q));
    $('#ctGrid').innerHTML = items.map((it) => {
      const out = oos.has(it.id);
      const n = S.cart.get(it.id) || 0;
      return `<button type="button" class="ct-tile${out ? ' out' : ''}" data-add="${esc(it.id)}"${out ? ' disabled' : ''}><span class="ct-ic">${esc(it.icon || '🍽️')}</span><b>${esc(it.name)}</b><span>${LH.fmt(it.price)}${out ? ' · sold out' : ''}</span>${n ? `<em>${n}</em>` : ''}</button>`;
    }).join('') || '<p class="muted">No items match.</p>';
  }
  const m2 = (n) => LH.fmt(Number.isInteger(n) ? n : Number(n.toFixed(2)));
  function renderCart() {
    const L = lines();
    $('#ctLines').innerHTML = L.length ? L.map(([id, q]) => {
      const it = LH.ITEMS.get(id);
      return `<div class="ct-line"><span class="ct-nm">${esc(it.name)}</span><span class="ct-qty"><button type="button" data-dec="${esc(id)}" aria-label="Less">−</button><b>${q}</b><button type="button" data-inc="${esc(id)}" aria-label="More">+</button></span><span class="ct-amt">${LH.fmt(LH.priceAt(id, Date.now()) * q)}</span></div>`;
    }).join('') : '<p class="muted">Tap items to add them to the bill.</p>';
    const t = totals();
    const rows = [['Subtotal', LH.fmt(t.sub)]];
    if (t.disc) rows.push([S.cpRes ? `Coupon ${esc(S.cp)}` : 'Discount', `−${LH.fmt(t.disc)}`]);
    if (t.rate) rows.push([gstOf().gx ? `GST ${t.rate}%` : `GST ${t.rate}% (included)`, m2(t.tax)]);
    $('#ctTotals').innerHTML = `${rows.map(([l, v]) => `<div><span>${l}</span><span>${v}</span></div>`).join('')}<div class="ct-grand"><span>Total</span><span>${LH.fmt(t.total)}</span></div>`;
    $('#ctCash').hidden = S.pm !== 'cash';
    const quick = [...new Set([t.total, ...[50, 100, 200, 500, 2000].filter((v) => v > t.total).slice(0, 3)])].filter((v) => v > 0);
    $('#ctQuick').innerHTML = L.length ? quick.map((v) => `<button type="button" class="btn ghost sm" data-tn="${v}">${LH.fmt(v)}</button>`).join('') : '';
    const given = Math.floor(Number(S.tn)) || 0;
    $('#ctChange').textContent = given >= t.total && L.length ? `Change to return: ${LH.fmt(given - t.total)}` : given ? 'Cash given is less than the total' : '';
    $('#ctDisc').disabled = !!S.cpRes;
    $('#ctCpMsg').textContent = S.cpMsg;
    scheduleCoupon();
    $('#ctCharge').disabled = S.busy || !L.length;
    $('#ctCharge').textContent = S.busy ? 'Billing…' : `Charge ${L.length ? LH.fmt(t.total) : ''} & print (F9)`;
    document.querySelectorAll('#ctGrid [data-add]').forEach((b) => { const n = S.cart.get(b.dataset.add); const em = b.querySelector('em'); if (n) { if (em) em.textContent = n; else b.insertAdjacentHTML('beforeend', `<em>${n}</em>`); } else if (em) em.remove(); });
  }
  function renderForm() {
    $('#ctTbl').value = S.tbl; $('#ctN').value = S.n; $('#ctP').value = S.p; $('#ctEm').value = S.em; $('#ctNt').value = S.nt; $('#ctDisc').value = S.disc; $('#ctCp').value = S.cp; $('#ctTn').value = S.tn;
    document.querySelectorAll('#ctSvc button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.svc));
    document.querySelectorAll('#ctPm button').forEach((b) => b.classList.toggle('on', b.dataset.v === S.pm));
    $('#ctTblRow').hidden = S.svc !== 'dine';
  }
  function renderPrinter() {
    const c = P.getCfg();
    const way = { auto: 'auto', bt: 'Bluetooth', usb: 'USB', rawbt: 'RawBT', browser: 'browser dialog' }[c.transport];
    const el = $('#ctPrinter');
    if (el) el.textContent = `🖨 ${c.paper} mm · ${P.colsOf(c)} cols · ${way}`;
  }
  const statusChip = (o) => {
    const s = api.statusOf(o.id);
    return `<span class="chip ${s === 'rejected' ? 'warn' : 'ok'}">${esc(LH.statusLabel(o, s) === 'Rejected' ? 'Void' : LH.statusLabel(o, s))}</span>`;
  };
  function renderRecent() {
    const list = [...api.getOrders().values()].filter((o) => o.src === 'counter').sort((a, b) => b.ts - a.ts).slice(0, 15);
    $('#ctRecent').innerHTML = list.map((o) => {
      const void_ = api.statusOf(o.id) === 'rejected';
      return `<tr><td class="oid">${esc(o.bn || o.id)}</td><td>${new Date(o.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td><td>${o.it.reduce((s, [, q]) => s + q, 0)}</td><td>${LH.fmt(o.total)}</td><td>${esc({ cash: 'Cash', upi: 'UPI', card: 'Card' }[o.pm] || '')}</td><td>${statusChip(o)}</td>
<td class="ct-racts">${void_ ? '' : `<button class="btn ghost sm" data-bill="${esc(o.id)}" title="Print on the thermal printer">Bill</button><button class="btn ghost sm" data-inv="${esc(o.id)}" title="A4 invoice / save as PDF">Invoice</button><button class="btn ghost sm" data-dl="${esc(o.id)}" title="Download invoice file">⬇</button><button class="btn ghost sm" data-wa="${esc(o.id)}" title="Share on WhatsApp">WhatsApp</button><button class="btn danger sm" data-void="${esc(o.id)}">Void</button>`}</td></tr>`;
    }).join('') || '<tr><td colspan="7" class="muted">No counter bills yet.</td></tr>';
    const parked = LH.store.get('parked', []);
    $('#ctParked').innerHTML = parked.length ? `<h3 class="sec-title">Parked bills</h3><div class="ct-parked">${parked.map((p, i) => `<span class="chip">${esc(p.label)}<button class="btn ghost sm" data-resume="${i}">Resume</button><button class="btn ghost sm" data-drop="${i}">✕</button></span>`).join('')}</div>` : '';
  }
  function refresh() { if (!api) return; renderPrinter(); renderRecent(); }

  /* ---------- Coupon: the relay prices the bill and applies the rules; this only shows the result. It re-checks whenever the bill changes. ---------- */
  let cpTimer = 0, cpSeq = 0;
  const cpKey = () => JSON.stringify([S.cp, lines(), S.svc, S.p]);
  async function checkCoupon() {
    const key = cpKey(), seq = ++cpSeq;
    let res = null, msg = '';
    if (S.cp.length >= 4 && lines().length) {
      const r = await LH.couponCheck({ cp: S.cp, it: lines(), svc: S.svc, p: S.p });
      if (seq !== cpSeq) return;
      if (r.ok) { res = { disc: r.disc, lbl: r.lbl }; msg = `${r.lbl} applied`; } else msg = r.reason || 'This coupon cannot be used';
    }
    S.cpRes = res; S.cpMsg = msg; S.cpKey = key;
    renderCart();
  }
  function scheduleCoupon() {
    clearTimeout(cpTimer);
    if (S.cp.length < 4 || !lines().length) { S.cpRes = null; S.cpMsg = ''; S.cpKey = cpKey(); return; }
    if (S.cpKey === cpKey()) return;
    cpTimer = setTimeout(() => { checkCoupon().catch(() => {}); }, 600);
  }

  /* ---------- Actions ---------- */
  function confirmUpi(total) {
    return new Promise((resolve) => {
      api.openModal(`<h3>Collect ${LH.fmt(total)} by UPI</h3><p class="muted">Ask the customer to scan, then confirm once the payment shows in your UPI app.</p><div style="text-align:center;margin:10px 0"><img src="${UPI_QR}" alt="UPI QR" style="max-width:240px;width:100%;border-radius:10px;background:#fff"></div><div class="stack"><button class="btn primary" data-ok>Payment received</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
      let done = false;
      const fin = (v) => { if (!done) { done = true; resolve(v); } };
      $('#modalCard').onclick = (e) => { if (e.target.closest('[data-ok]')) { fin(true); api.closeModal(); } else if (e.target.closest('[data-modal-close]')) fin(false); };
      const obs = new MutationObserver(() => { if ($('#modal').hidden) { fin(false); obs.disconnect(); } });
      obs.observe($('#modal'), { attributes: true, attributeFilter: ['hidden'] });
    });
  }
  async function printBill(o, kitchen) {
    const r = await P.printBill(LH, o, { biz: biz(), paid: api.paid(o), kitchen: kitchen ?? P.getCfg().kitchen });
    if (r.note) api.toast(r.note, 'bad');
    return r;
  }
  async function charge() {
    if (S.busy || !lines().length) return;
    if (S.cp.length >= 4) {
      clearTimeout(cpTimer); S.busy = true; renderCart();
      try { await checkCoupon(); } catch (e) { /* shown below */ }
      S.busy = false;
      if (!S.cpRes) { renderCart(); api.toast(S.cpMsg || 'The coupon could not be checked. Clear it to bill without one.', 'bad'); return; }
    }
    const t = totals();
    const given = Math.floor(Number(S.tn)) || 0;
    if (S.pm === 'cash' && given && given < t.total) { api.toast('Cash given is less than the total.', 'bad'); return; }
    if (S.pm === 'upi' && !(await confirmUpi(t.total))) return;
    S.busy = true; renderCart();
    try {
      const o = await LH.publishCounterOrder(draft());
      resetCart(); renderForm(); renderGrid();
      api.toast(`Billed ${o.bn} · ${LH.fmt(o.total)}${o.tn ? ` · change ${LH.fmt(o.tn - o.total)}` : ''}`, 'ok');
      S.busy = false; renderCart();
      await printBill(o);
    } catch (e) {
      api.toast(String((e && e.message) || 'Could not create the bill.').slice(0, 140), 'bad');
    } finally { S.busy = false; renderCart(); refresh(); }
  }

  const invoiceDoc = (o) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice ${esc(o.bn || o.id)}</title><style>body{margin:0;background:#f3f4f6;padding:24px}.sheet{max-width:760px;margin:0 auto;background:#fff;padding:28px;border-radius:8px}@media print{body{background:#fff;padding:0}.sheet{padding:0;max-width:none}@page{margin:12mm}}</style></head><body><div class="sheet">${window.LHMail.invoiceHtml(LH, o, { paid: api.paid(o), biz: biz() })}</div></body></html>`;
  function download(o) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([invoiceDoc(o)], { type: 'text/html' }));
    a.download = `Invoice-${String(o.bn || o.id).replace(/[^A-Za-z0-9]+/g, '-')}.html`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  function whatsapp(o) {
    const d = String(o.p || '').replace(/\D/g, '');
    const to = d.length === 10 ? `91${d}` : d.length >= 11 ? d : '';
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(window.LHMail.invoiceText(LH, o, { paid: api.paid(o), biz: biz() }))}`, '_blank', 'noopener');
  }
  function park() {
    if (!lines().length) return;
    const parked = LH.store.get('parked', []).slice(0, 9);
    parked.unshift({ label: `${S.svc === 'dine' ? (S.tbl || 'Dine-in') : 'Takeaway'} · ${LH.fmt(totals().total)}`, cart: { it: [...S.cart.entries()], svc: S.svc, tbl: S.tbl, n: S.n, p: S.p, em: S.em, nt: S.nt, disc: S.disc, pm: S.pm } });
    LH.store.set('parked', parked);
    resetCart(); renderForm(); renderGrid(); renderCart(); renderRecent();
    api.toast('Bill parked. Resume it below.', 'ok');
  }

  /* ---------- Wiring ---------- */
  function wireTab() {
    const tab = $('#tab-counter');
    const seg = (id, fn) => $(id).addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (b) { fn(b.dataset.v); saveCart(); renderForm(); renderCart(); } });
    seg('#ctSvc', (v) => { S.svc = v; });
    seg('#ctPm', (v) => { S.pm = v; });
    const bind = (id, key, clean) => $(id).addEventListener('input', (e) => { S[key] = clean ? clean(e.target.value) : e.target.value; saveCart(); renderCart(); });
    const digits = (v) => v.replace(/\D/g, '');
    bind('#ctTbl', 'tbl'); bind('#ctN', 'n'); bind('#ctP', 'p', (v) => v.replace(/[^\d+]/g, '')); bind('#ctEm', 'em'); bind('#ctNt', 'nt'); bind('#ctDisc', 'disc', digits); bind('#ctCp', 'cp', (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '')); bind('#ctTn', 'tn', digits);
    $('#ctSearch').addEventListener('input', (e) => { S.q = e.target.value; renderGrid(); });
    tab.addEventListener('click', (e) => {
      const t = (sel) => e.target.closest(sel);
      let b;
      if ((b = t('[data-cat]'))) { S.cat = b.dataset.cat; renderGrid(); }
      else if ((b = t('[data-add]'))) add(b.dataset.add);
      else if ((b = t('[data-inc]'))) add(b.dataset.inc, 1);
      else if ((b = t('[data-dec]'))) add(b.dataset.dec, -1);
      else if ((b = t('[data-tn]'))) { S.tn = b.dataset.tn; $('#ctTn').value = S.tn; renderCart(); }
      else if (t('#ctCharge')) charge();
      else if (t('#ctPark')) park();
      else if (t('#ctClear')) { resetCart(); renderForm(); renderGrid(); renderCart(); }
      else if ((b = t('[data-resume]'))) {
        const parked = LH.store.get('parked', []);
        const p = parked.splice(Number(b.dataset.resume), 1)[0];
        LH.store.set('parked', parked);
        if (p) { loadCart(p.cart); saveCart(); renderForm(); renderGrid(); renderCart(); renderRecent(); }
      } else if ((b = t('[data-drop]'))) { const parked = LH.store.get('parked', []); parked.splice(Number(b.dataset.drop), 1); LH.store.set('parked', parked); renderRecent(); }
      else if ((b = t('[data-bill]'))) printBill(api.getOrders().get(b.dataset.bill), false);
      else if ((b = t('[data-inv]'))) api.printInvoice(api.getOrders().get(b.dataset.inv));
      else if ((b = t('[data-dl]'))) download(api.getOrders().get(b.dataset.dl));
      else if ((b = t('[data-wa]'))) whatsapp(api.getOrders().get(b.dataset.wa));
      else if ((b = t('[data-void]'))) api.askReject(b.dataset.void);
    });
    document.addEventListener('keydown', (e) => {
      if (!tab.classList.contains('on') || !$('#modal').hidden) return;
      if (e.key === 'F2') { e.preventDefault(); $('#ctSearch').focus(); }
      else if (e.key === 'F9') { e.preventDefault(); charge(); }
      else if (e.key === 'Escape' && document.activeElement === $('#ctSearch')) { S.q = ''; $('#ctSearch').value = ''; $('#ctSearch').blur(); renderGrid(); }
    });
    LH.on('cfg', () => { if (tab.classList.contains('on')) renderGrid(); });
    LH.on('biz', () => { renderCart(); });
    LH.on('menu', () => { renderGrid(); renderCart(); });
  }

  /* ---------- Settings: business details, GST and printing ---------- */
  const sel = (id, opts, cur) => `<select class="pr-in" id="${id}">${opts.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  const chk = (id, cur, label) => `<label class="pr-chk"><input type="checkbox" id="${id}"${cur ? ' checked' : ''}> ${label}</label>`;
  const fld = (label, inner, hint) => `<label class="pr-f"><span>${label}</span>${inner}${hint ? `<small>${hint}</small>` : ''}</label>`;
  function sampleOrder() {
    const items = LH.MENU.flatMap((c) => c.items).slice(0, 3);
    if (!items.length) return null;
    const g = gstOf();
    return LH.validateOrder({ id: 'OG-SAMPLE234', ts: Date.now(), src: 'counter', bn: 'OGC/2627/000001', pm: 'cash', tn: 500, tbl: 'G4', svc: 'dine', ...g, it: [[items[0].id, 2], [items[1].id, 1], [items[2].id, 3]] });
  }
  function renderPreview() {
    const el = $('#prPreview');
    if (!el) return;
    const o = sampleOrder();
    el.innerHTML = o ? P.toHtml(P.receiptOps(LH, o, { cfg: P.getCfg(), biz: biz(), kind: 'html', paid: true }), P.getCfg(), { preview: true }) : '';
    const c = P.getCfg();
    $('#prInfo').textContent = `${c.paper} mm paper · ${P.colsOf(c)} characters per line · ${P.PAPER[c.paper].dots} dots`;
    renderPrinter();
  }
  function mountSettings() {
    const host = $('#printSettings');
    if (!host) return;
    const b = biz();
    const c = P.getCfg();
    host.innerHTML = `
<div class="panel wide"><h3>Business &amp; GST</h3>
  <p class="muted">Printed on every counter bill and invoice. Shared by all console devices.</p>
  <div class="pr-grid">
    ${fld('Business name', `<input class="pr-in" id="bzName" maxlength="40" value="${esc(b.name)}">`)}
    ${fld('Phone', `<input class="pr-in" id="bzPh" maxlength="20" value="${esc(b.ph)}">`)}
    ${fld('Address', `<input class="pr-in" id="bzAddr" maxlength="120" value="${esc(b.addr)}">`)}
    ${fld('GSTIN', `<input class="pr-in" id="bzGstin" maxlength="15" value="${esc(b.gstin)}" placeholder="15 characters">`)}
    ${fld('FSSAI licence no.', `<input class="pr-in" id="bzFssai" maxlength="14" value="${esc(b.fssai)}">`)}
    ${fld('Bill footer', `<input class="pr-in" id="bzFt" maxlength="80" value="${esc(b.ft)}">`)}
    ${fld('UPI ID (for pay QR on bill)', `<input class="pr-in" id="bzUpi" maxlength="60" value="${esc(b.upi)}" placeholder="name@bank">`)}
  </div>
  <div class="cfg-row"><div><h4>Charge GST on counter bills</h4><p>Off by default. Online orders are never taxed by the console.</p></div><label class="switch"><input type="checkbox" id="bzGon"${b.gon ? ' checked' : ''}><span class="track"></span></label></div>
  <div class="pr-grid">
    ${fld('GST rate', sel('bzGr', [[5, '5%'], [12, '12%'], [18, '18%'], [28, '28%']], b.gr))}
    ${fld('Prices', sel('bzGx', [['0', 'Include GST (menu prices stay the same)'], ['1', 'GST added on top']], b.gx ? '1' : '0'))}
  </div>
  <p class="muted" id="bzMsg" role="status"></p>
  <button class="btn primary sm" id="bzSave">Save business details</button></div>
<div class="panel wide"><h3>Printing</h3>
  <p class="muted">Saved on this device only. Pick a starting layout for your printer, then fine-tune.</p>
  <div class="pr-grid">
    ${fld('Printer layout', sel('prPreset', Object.entries(P.PRESETS).map(([k, v]) => [k, v.label]), c.preset))}
    ${fld('Paper width', sel('prPaper', [[58, '58 mm (most mobile printers)'], [80, '80 mm (RETSOL RTP-81, desk printers)']], c.paper))}
    ${fld('Font', sel('prFont', [['a', 'A, larger (32 / 48 columns)'], ['b', 'B, smaller (42 / 64 columns)']], c.font))}
    ${fld('Item layout', sel('prLayout', [['compact', 'Compact (qty, name, amount)'], ['standard', 'Standard (item, qty, amount)'], ['detailed', 'Detailed (name, then qty x rate)']], c.layout))}
    ${fld('Characters per line', `<input class="pr-in" id="prCols" inputmode="numeric" maxlength="2" value="${c.cols || ''}" placeholder="Auto">`, 'Leave blank unless your printer wraps early')}
    ${fld('Currency on bill', sel('prCur', [['Rs.', 'Rs. (works on every printer)'], ['₹', '₹ (browser print only)'], ['', 'Numbers only']], c.cur))}
    ${fld('Code page', sel('prCp', [['pc437', 'PC437 (default)'], ['pc858', 'PC858 (Latin)'], ['wpc1252', 'WPC1252 (accents)']], c.codepage))}
    ${fld('Paper cut', sel('prCut', [['partial', 'Partial cut'], ['full', 'Full cut'], ['none', 'No cutter (tear off)']], c.cut))}
    ${fld('Feed lines after bill', `<input class="pr-in" id="prFeed" inputmode="numeric" maxlength="2" value="${c.feed}">`)}
    ${fld('Line spacing (dots)', `<input class="pr-in" id="prSp" inputmode="numeric" maxlength="2" value="${c.spacing}" placeholder="Default">`)}
    ${fld('Copies', `<input class="pr-in" id="prCopies" inputmode="numeric" maxlength="1" value="${c.copies}">`)}
    ${fld('Side margin (mm, browser print)', `<input class="pr-in" id="prMargin" inputmode="numeric" maxlength="2" value="${c.margin}">`)}
    ${fld('Send to', sel('prTransport', [['auto', 'Automatic (paired printer, else print dialog)'], ['bt', 'Bluetooth (Chrome / Edge)'], ['usb', 'USB (Chrome / Edge)'], ['rawbt', 'RawBT app (Android)'], ['browser', 'Browser print dialog']], c.transport))}
  </div>
  <div class="pr-checks">${chk('prKitchen', c.kitchen, 'Also print a kitchen ticket')}${chk('prDrawer', c.drawer, 'Open cash drawer on cash bills')}${chk('prLogo', c.logo, 'Print logo')}${chk('prQr', c.qr, 'UPI pay QR on unpaid bills')}${chk('prWords', c.words, 'Amount in words')}</div>
  <div class="stack row2"><button class="btn ghost sm" id="prPairBt">Pair Bluetooth printer</button><button class="btn ghost sm" id="prPairUsb">Pair USB printer</button><button class="btn ghost sm" id="prTest">Print test page</button><button class="btn ghost sm" id="prSample">Print sample bill</button></div>
  <p class="muted" id="prMsg" role="status">${P.hasBt() ? 'Bluetooth: available.' : 'Bluetooth: not available in this browser.'} ${P.hasUsb() ? 'USB: available.' : 'USB: not available in this browser.'} Ethernet printers print through the print dialog (install the printer driver on this computer).</p>
  <div class="pr-prev"><div class="muted" id="prInfo"></div><div id="prPreview"></div></div></div>`;
    renderPreview();
  }
  function wireSettings() {
    const host = $('#printSettings');
    if (!host) return;
    const num = (id) => Math.floor(Number($(id).value)) || 0;
    const read = () => ({
      paper: Number($('#prPaper').value), font: $('#prFont').value, layout: $('#prLayout').value, cols: num('#prCols'), cur: $('#prCur').value, codepage: $('#prCp').value,
      cut: $('#prCut').value, feed: num('#prFeed'), spacing: num('#prSp'), copies: num('#prCopies') || 1, margin: num('#prMargin'), transport: $('#prTransport').value,
      kitchen: $('#prKitchen').checked, drawer: $('#prDrawer').checked, logo: $('#prLogo').checked, qr: $('#prQr').checked, words: $('#prWords').checked
    });
    host.addEventListener('change', (e) => {
      if (e.target.id === 'prPreset') { P.applyPreset(e.target.value); mountSettings(); return; }
      if (e.target.closest('.panel.wide + .panel.wide')) { P.setCfg(read()); renderPreview(); }
    });
    host.addEventListener('input', (e) => { if (/^pr(Cols|Feed|Sp|Copies|Margin)$/.test(e.target.id)) { P.setCfg(read()); renderPreview(); } });
    const msg = (id, t) => { $(id).textContent = t; };
    host.addEventListener('click', async (e) => {
      const id = e.target.id;
      if (id === 'bzSave') {
        try {
          await LH.publishBiz({ name: $('#bzName').value, ph: $('#bzPh').value, addr: $('#bzAddr').value, gstin: $('#bzGstin').value, fssai: $('#bzFssai').value, ft: $('#bzFt').value, upi: $('#bzUpi').value, gon: $('#bzGon').checked, gr: Number($('#bzGr').value), gx: $('#bzGx').value === '1' });
          msg('#bzMsg', 'Saved. New bills use these details.'); renderPreview(); renderCart();
        } catch (err) { msg('#bzMsg', `Could not save: ${String((err && err.message) || err).slice(0, 100)}`); }
      } else if (id === 'prPairBt' || id === 'prPairUsb') {
        try { msg('#prMsg', `Paired: ${await P.pair(id === 'prPairBt' ? 'bt' : 'usb')}. Use Print test page to check.`); } catch (err) { msg('#prMsg', `Could not pair: ${String((err && err.message) || err).slice(0, 120)}`); }
      } else if (id === 'prTest' || id === 'prSample') {
        const o = id === 'prSample' ? sampleOrder() : null;
        const r = o ? await P.printBill(LH, o, { biz: biz(), paid: true, kitchen: P.getCfg().kitchen }) : await P.printTest();
        msg('#prMsg', r.note || `Sent via ${r.via === 'browser' ? 'the print dialog' : r.via === 'bt' ? 'Bluetooth' : r.via === 'usb' ? 'USB' : r.via}.`);
      }
    });
  }

  function mount(a) {
    api = a;
    P.init(LH.store);
    mountTab();
    loadCart(LH.store.get('cart', null));
    wireTab();
    renderForm(); renderGrid(); renderCart(); renderRecent(); renderPrinter();
    mountSettings();
    wireSettings();
    LH.on('biz', () => { if (!document.activeElement || !document.activeElement.closest('#printSettings')) mountSettings(); });
  }
  // Called when the tab opens or the menu/orders change.
  function show() { if (!api) return; renderGrid(); renderCart(); renderRecent(); }

  window.LHCounter = { mount, refresh, show, download, whatsapp, invoiceDoc };
})();
