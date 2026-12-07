/* Platform console: sign-in, dashboard, takeaway POS and kitchen board over the platform API. */
(() => {
  'use strict';
  const API = 'https://ogbox-platform.andrewvijaykumar123.workers.dev';
  const TENANT = 'ogbox';
  const $ = (id) => document.getElementById(id);
  const money = (p) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const st = { outlet: '', tab: 'dash', cart: new Map(), busy: false };

  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const k of kids.flat()) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const say = (m) => { $('msg').textContent = m ?? ''; };
  const device = () => sessionStorage.getItem('ogp.d') || (sessionStorage.setItem('ogp.d', crypto.randomUUID()), sessionStorage.getItem('ogp.d'));

  async function api(method, path, body, extra) {
    const t = sessionStorage.getItem('ogp.t');
    const res = await fetch(API + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}), ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.status === 204) return null;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && t) signOut();
      const e = new Error(j.error?.message ?? `Request failed (${res.status})`);
      e.code = j.error?.code;
      e.status = res.status;
      throw e;
    }
    return j;
  }

  async function signIn(email, password, mfaCode) {
    const fb = window.LH_FIREBASE;
    const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(fb.apiKey)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('Wrong email or password');
    const s = await api('POST', '/v1/auth/session', { tenantId: TENANT, idToken: j.idToken, deviceId: device(), ...(mfaCode ? { mfaCode } : {}) });
    sessionStorage.setItem('ogp.t', s.token);
  }

  function signOut() {
    api('DELETE', '/v1/auth/session').catch(() => undefined);
    sessionStorage.removeItem('ogp.t');
    for (const id of ['tabs', 'who']) $(id).hidden = true;
    for (const id of ['dash', 'pos', 'kds']) $(id).hidden = true;
    $('login').hidden = false;
  }

  async function start() {
    const outlets = (await api('GET', '/v1/outlets')).items;
    const sel = $('outlet');
    sel.replaceChildren(...outlets.map((o) => h('option', { value: o.id }, o.name)));
    st.outlet = outlets[0]?.id ?? '';
    $('login').hidden = true;
    $('tabs').hidden = false;
    $('who').hidden = false;
    tab(st.tab);
  }

  function tab(name) {
    st.tab = name;
    for (const b of $('tabs').querySelectorAll('button')) {
      if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    }
    for (const id of ['dash', 'pos', 'kds']) $(id).hidden = id !== name;
    say('');
    if (name === 'dash') dash();
    if (name === 'pos') pos();
    if (name === 'kds') kds();
  }

  async function guard(fn) {
    try { await fn(); } catch (e) { say(e.message); }
  }

  const dash = () => guard(async () => {
    const d = today();
    const r = await api('GET', `/v1/outlets/${st.outlet}/reports/sales?from=${d}&to=${d}`);
    const card = (label, v) => h('div', { class: 'card' }, h('b', {}, v), h('span', {}, label));
    $('dash').replaceChildren(
      h('h2', {}, `Today, ${d}`),
      h('div', { class: 'cards' }, card('Completed orders', r.orders), card('Net sales', money(r.netSales)), card('Takings', money(r.takings)), card('Tax', money(r.tax)), card('Discounts', money(r.discounts)), card('Refunds', money(r.refunds)), card('Average order', money(r.aovGross))),
      h('h3', {}, 'By channel'), h('ul', {}, Object.entries(r.byChannel).map(([k, v]) => h('li', {}, `${k}: ${v.orders} orders, ${money(v.takings)}`))),
      h('h3', {}, 'By payment method'), h('ul', {}, Object.entries(r.byMethod).map(([k, v]) => h('li', {}, `${k}: ${money(v)}`))),
    );
  });

  // ---- POS ----
  const pos = () => guard(async () => {
    const menu = (await api('GET', `/v1/outlets/${st.outlet}/menu`)).items.filter((i) => i.available);
    $('menu').replaceChildren(...menu.map((i) => h('button', { type: 'button', onclick: () => { const c = st.cart.get(i.id) ?? { name: i.name, price: i.price, qty: 0 }; c.qty++; st.cart.set(i.id, c); cart(); } }, i.name, h('small', {}, money(i.price)))));
    cart();
    await orders();
  });

  function cart() {
    $('cart').replaceChildren(...[...st.cart].map(([id, c]) => h('li', {}, `${c.qty} × ${c.name} · ${money(c.price * c.qty)} `,
      h('button', { type: 'button', 'aria-label': `Remove one ${c.name}`, onclick: () => { c.qty--; if (c.qty <= 0) st.cart.delete(id); cart(); } }, '−'))));
    $('total').textContent = `Total ${money([...st.cart.values()].reduce((a, c) => a + c.price * c.qty, 0))}`;
    $('place').disabled = !st.cart.size;
  }

  async function orders() {
    const list = (await api('GET', `/v1/outlets/${st.outlet}/orders?limit=40`)).items.filter((o) => o.businessDate === today());
    $('orders').replaceChildren(...list.map(orderRow));
  }

  function orderRow(o) {
    const due = o.totals.payable - o.paid;
    const method = h('select', { 'aria-label': `Payment method for ${o.number}` }, ...['cash', 'card', 'upi_qr', 'counter'].map((m) => h('option', { value: m }, m.replace('_', ' '))));
    const acts = h('div', { class: 'actions' });
    if (due > 0 && !['cancelled', 'pending_payment'].includes(o.status)) acts.append(method, h('button', { type: 'button', onclick: () => pay(o, method.value, due) }, `Take ${money(due)}`));
    if (due <= 0 && ['ready', 'served'].includes(o.status)) acts.append(h('button', { type: 'button', onclick: () => move(o.id, 'completed') }, 'Complete'));
    if (['open', 'placed'].includes(o.status)) acts.append(h('button', { type: 'button', onclick: () => confirm(`Cancel ${o.number}?`) && move(o.id, 'cancelled') }, 'Cancel'));
    return h('li', {}, `${o.number} · ${o.status} · ${money(o.totals.payable)} · paid ${money(o.paid)}`, acts);
  }

  const move = (id, to) => guard(async () => { await api('POST', `/v1/orders/${id}/transition`, { to }); await orders(); });

  const pay = (o, method, amount) => guard(async () => {
    const body = { method, amount, ...(method === 'cash' ? {} : { reference: 'manual' }) };
    const key = { 'idempotency-key': crypto.randomUUID() };
    try {
      await api('POST', `/v1/orders/${o.id}/payments`, body, key);
    } catch (e) {
      if (!/shift/i.test(e.message)) throw e;
      await api('POST', `/v1/outlets/${st.outlet}/shifts`, {});
      await api('POST', `/v1/orders/${o.id}/payments`, body, key);
    }
    say(`Payment of ${money(amount)} recorded`);
    await orders();
  });

  async function place() {
    if (st.busy || !st.cart.size) return;
    st.busy = true;
    try {
      const items = [...st.cart].map(([itemId, c]) => ({ itemId, qty: c.qty }));
      const o = await api('POST', `/v1/outlets/${st.outlet}/orders`, { channel: 'take', items }, { 'idempotency-key': crypto.randomUUID() });
      st.cart.clear();
      cart();
      say(`Order ${o.number} sent to the kitchen`);
      await orders();
    } catch (e) { say(e.message); } finally { st.busy = false; }
  }

  // ---- Kitchen ----
  const NEXT = { new: ['preparing', 'Start'], preparing: ['ready', 'Ready'] };
  const kds = () => guard(async () => {
    const items = (await api('GET', `/v1/outlets/${st.outlet}/kitchen`)).items;
    $('board').replaceChildren(...(items.length ? items : [h('p', {}, 'No open tickets.')]).map((t) => (t.id ? ticket(t) : t)));
  });
  function ticket(t) {
    const nx = NEXT[t.status];
    return h('article', { class: `tk ${t.sla}` }, h('h3', {}, `#${t.number} · ${t.station}`), h('p', {}, `${Math.floor(t.elapsedMs / 60_000)} min · ${t.sla}`),
      h('ul', {}, t.items.map((i) => h('li', {}, `${i.qty} × ${i.name}${i.notes ? ` (${i.notes})` : ''}`))),
      nx ? h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => guard(async () => { await api('POST', `/v1/kots/${t.id}/status`, { status: nx[0] }); await kds(); }) }, nx[1])) : '');
  }

  $('lf').addEventListener('submit', (e) => {
    e.preventDefault();
    guard(async () => {
      say('Signing in…');
      await signIn($('em').value.trim(), $('pw').value, $('mf').value.trim());
      $('pw').value = '';
      say('');
      await start();
    });
  });
  $('tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) tab(b.dataset.tab); });
  $('outlet').addEventListener('change', (e) => { st.outlet = e.target.value; tab(st.tab); });
  $('out').addEventListener('click', signOut);
  $('place').addEventListener('click', place);
  setInterval(() => { if (!document.hidden && st.tab === 'kds' && sessionStorage.getItem('ogp.t')) kds(); }, 15_000);
  if (sessionStorage.getItem('ogp.t')) guard(start);
})();
