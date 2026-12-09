/* OG Box storefront */
(() => {
  'use strict';
  const { MENU, ITEMS, STATUS, fmt, esc, store, UPI } = window.LH;
  const LH = window.LH;
  LH.init('shop');
  LH.connect('ops');

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const LHM = window.LHM;

  /* ---------- State ---------- */
  let cart = store.get('cart', {});
  // Saved orders come from this device's storage: drop anything malformed rather than letting it break the page.
  const loadOrders = (fallback) => {
    const raw = store.get('orders', fallback);
    return (Array.isArray(raw) ? raw : []).filter((o) => o && typeof o === 'object' && LH.validId(o.id) && Array.isArray(o.it) && o.it.every((l) => Array.isArray(l) && l.length === 2 && typeof l[0] === 'string' && Number.isInteger(l[1]) && l[1] >= 1 && l[1] <= 25) && Number.isInteger(o.total) && o.total > 0 && o.total <= 100000)
      .map((o) => (o.fb && !(Number.isInteger(o.fb.sr) && o.fb.sr >= 1 && o.fb.sr <= 5) ? { ...o, fb: null } : o)).slice(0, 25);
  };
  let orders = loadOrders([]);
  const filters = { q: '', diet: 'all' };
  let checkout = false;
  let payMethod = store.get('pay', 'upi');
  if (!['upi', 'counter'].includes(payMethod)) payMethod = 'upi';
  let service = store.get('svc', 'dine');
  if (!['dine', 'take', 'deliver'].includes(service)) service = 'dine';
  let lastPlaced = store.get('lastPlaced', 0);
  // Delivery: the customer's chosen spot (GPS or map pin). Only reused for 30 minutes, then we ask again.
  let geo = store.get('geo', null);
  if (!geo || !LH.validPoint(geo.lat, geo.lng) || Date.now() - (geo.ts || 0) > 30 * 60000) geo = null;
  let geoState = 'idle', geoNote = '', locReq = 0, pickCtl = null, pickToken = 0;
  const riders = new Map();

  const orderable = (id) => ITEMS.has(id) && !ITEMS.get(id).hide;
  cart = Object.fromEntries(Object.entries(cart && typeof cart === 'object' ? cart : {}).filter(([id, q]) => orderable(id) && Number.isInteger(q) && q > 0 && q <= 25));
  const saveCart = () => store.set('cart', cart);
  const saveOrders = () => {
    store.set('orders', orders.slice(0, 25));
    LH.watch(orders.filter((o) => !['completed', 'rejected'].includes(o.status)).map((o) => o.id));
  };
  saveOrders();
  const isOut = (id) => LH.getCfg().oos.includes(id);
  const cartLines = () => Object.entries(cart).map(([id, qty]) => ({ item: ITEMS.get(id), qty }));
  const cartCount = () => Object.values(cart).reduce((a, b) => a + b, 0);
  const cartTotal = () => cartLines().reduce((s, l) => s + l.item.price * l.qty, 0);
  const DIET = { v: 'Veg', e: 'Egg', n: 'Non-veg' };

  /* ---------- Toasts ---------- */
  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => LHM.dismiss(el), 3200);
  }

  /* ---------- Last-resort error reporting ---------- */
  // An uncaught error must never leave the page looking dead; tell the customer, but do not spam them.
  let lastErr = 0;
  const reportError = () => {
    const t = Date.now();
    if (t - lastErr < 5000) return;
    lastErr = t;
    try { toast('Something went wrong. Please reload the page if it misbehaves.', 'bad'); } catch (e) { /* nothing else we can do */ }
  };
  // Offline/network Firestore failures are expected and already surfaced elsewhere, so they never raise this alarm.
  const noisyReason = (r) => !!r && (r.code === 'unavailable' || r.code === 'offline' || r.code === 'cancelled' || r.name === 'AbortError');
  window.addEventListener('error', reportError);
  window.addEventListener('unhandledrejection', (e) => { if (!noisyReason(e && e.reason)) reportError(); });

  /* ---------- Theme ---------- */
  const setTheme = (t) => {
    document.documentElement.dataset.theme = t;
    store.set('theme', t);
    const btn = $('#themeBtn');
    if (btn) btn.setAttribute('aria-label', `Switch to ${t === 'dark' ? 'light' : 'dark'} theme`);
  };
  setTheme(store.get('theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  // The new theme grows out of the button as a circle where the browser supports view transitions.
  $('#themeBtn').addEventListener('click', (e) => {
    const next = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    if (!document.startViewTransition || reduceMotion || document.visibilityState !== 'visible') { next(); return; }
    const r = e.currentTarget.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const t = document.startViewTransition(next);
    t.ready.then(() => document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] }, { duration: 700, easing: 'cubic-bezier(.22,.8,.24,1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
  });

  /* ---------- Box Hours: the room and the greeting follow the time of day ---------- */
  const GREETING = { dawn: 'Good morning', day: 'Good afternoon', dusk: 'Golden hour', night: 'Good evening' };
  function setHour() {
    const h = new Date().getHours();
    const band = h >= 5 && h < 11 ? 'dawn' : h >= 11 && h < 16 ? 'day' : h >= 16 && h < 19 ? 'dusk' : 'night';
    document.documentElement.dataset.hour = band;
    $('#greet').textContent = `${GREETING[band]} \u00b7 Caf\u00e9 & Kitchen`;
  }
  setHour();
  setInterval(setHour, 10 * 60000);

  /* ---------- Menu rendering ---------- */
  // Category hue on the brand ramp (orange 24 -> leaf 145): sections stay distinguishable
  // without leaving the palette, so cards, chips and headers all read as OG Box.
  const RAMP = (() => {
    const m = new Map();
    const n = MENU.length;
    MENU.forEach((c, i) => m.set(c.id, n > 1 ? Math.round(24 + (i / (n - 1)) * 121) : 24));
    return m;
  })();
  const hueOf = (catId) => RAMP.get(catId) ?? 24;

  const cardHTML = (it) => `
    <article class="card reveal${it.best ? ' is-best' : ''}" data-id="${it.id}" data-cat="${it.cat}" style="--h:${hueOf(it.cat)}">
      <div class="card-top" data-dish tabindex="0" role="button">
        <div class="emoji" aria-hidden="true">${it.icon}</div>
        <div><h3>${esc(it.name)}</h3>
          <div class="meta"><i class="dd ${it.diet}" title="${DIET[it.diet]}"></i>${it.best ? '<span class="tag">Bestseller</span>' : ''}<span class="tag out" hidden>Sold out</span></div></div>
      </div>
      ${it.desc ? `<p class="desc">${esc(it.desc)}</p>` : ''}
      <div class="card-bot"><span class="price">${fmt(it.price)}</span><span class="ctl"></span></div>
    </article>`;

  // The chip bar follows the section being read; rebuilt sections must be watched again.
  let catIO = null;
  const watchCats = () => { if (!catIO) return; catIO.disconnect(); $$('.cat').forEach((s) => catIO.observe(s)); };

  function buildSignature() {
    const picks = [...ITEMS.values()].filter((i) => i.best && !i.hide);
    const box = $('#signature');
    box.hidden = picks.length < 3;
    const row = $('#sigRow');
    const card = (it, clone) => {
      const c = MENU.find((x) => x.id === it.cat);
      return `<article class="sig" data-id="${it.id}" style="--h:${hueOf(it.cat)}"${clone ? ' aria-hidden="true"' : ''}><div class="sig-ico" aria-hidden="true">${it.icon}</div><h3>${esc(it.name)}</h3><p>${esc(it.desc || c.tagline)}</p><div class="sig-bot"><span class="price">${fmt(it.price)}</span><button class="add" data-sig="${it.id}"${clone ? ' tabindex="-1"' : ''}>Add</button></div></article>`;
    };
    // The track holds the cards twice so a CSS marquee can loop seamlessly (same technique as the ticker above).
    const html = box.hidden ? '' : `<div class="sig-track" style="--sig-dur:${Math.max(20, picks.length * 5)}s">${picks.map((it) => card(it)).join('')}${picks.map((it) => card(it, true)).join('')}</div>`;
    // Live menu updates rebuild this often; rewriting identical markup would restart the animation.
    if (row.dataset.h !== html) { row.innerHTML = html; row.dataset.h = html; }
    picks.forEach((it) => updateCard(it.id));
  }

  function buildMenu() {
    $('#menuRoot').innerHTML = MENU.map((c) => `
      <section class="cat" id="cat-${c.id}" data-cat="${c.id}" style="--h:${hueOf(c.id)}">
        <div class="cat-head reveal"><div class="cat-ico">${c.icon}</div><div><h2>${esc(c.name)}</h2><p>${esc(c.tagline)} · <span class="cnt">${c.items.length}</span> items</p></div></div>
        <div class="grid">${c.items.map(cardHTML).join('')}</div>
      </section>`).join('');
    $('#chips').innerHTML = MENU.map((c) => `<button class="chip" data-cat="${c.id}">${c.icon} ${esc(c.name.replace(/ \(.*\)/, ''))} <small>${c.items.length}</small></button>`).join('');
    $$('.card').forEach((card) => updateCard(card.dataset.id));
    buildSignature();
    watchCats();
    LHM.reveal();
    moveChipInk();
  }

  function updateCard(id) {
    const sel = CSS.escape(id);
    const out = isOut(id);
    const qty = cart[id] || 0;
    $$(`.sig[data-id="${sel}"]`).forEach((s) => {
      s.classList.toggle('sold', out);
      const b = $('[data-sig]', s);
      b.disabled = out;
      b.textContent = out ? 'Sold out' : qty ? `Add \u00b7 ${qty}` : 'Add';
    });
    const card = $(`.card[data-id="${sel}"]`);
    if (!card) return;
    card.classList.toggle('sold', out);
    $('.tag.out', card).hidden = !out;
    const ctl = $('.ctl', card);
    if (out) ctl.innerHTML = '<span class="tag out">Unavailable</span>';
    else if (qty) ctl.innerHTML = `<div class="step"><button data-act="dec" aria-label="Remove one">−</button><b>${qty}</b><button data-act="inc" aria-label="Add one">+</button></div>`;
    else ctl.innerHTML = '<button class="add" data-act="inc">Add</button>';
  }

  function applyFilters() {
    LHM.flip($('#menuRoot'), '.card, .cat-head', (el) => el.dataset.id || `h:${el.parentElement.dataset.cat}`, filterNow);
  }
  function filterNow() {
    const q = filters.q.trim().toLowerCase();
    let visible = 0;
    $$('.cat').forEach((sec) => {
      let n = 0;
      $$('.card', sec).forEach((card) => {
        const it = ITEMS.get(card.dataset.id);
        const show = (filters.diet === 'all' || it.diet === filters.diet) && (!q || `${it.name} ${MENU.find((c) => c.id === it.cat).name}`.toLowerCase().includes(q));
        card.hidden = !show;
        if (show) n++;
      });
      sec.hidden = n === 0;
      $('.cnt', sec).textContent = n;
      visible += n;
      const chip = $(`.chip[data-cat="${sec.dataset.cat}"]`);
      chip.hidden = n === 0;
      $('small', chip).textContent = n;
    });
    $('#emptyMsg').hidden = visible > 0;
    moveChipInk();
  }

  $('#search').addEventListener('input', (e) => { filters.q = e.target.value; applyFilters(); });
  const moveDietInk = LHM.glider($('.diet'));
  $('.diet').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-diet]');
    if (!b) return;
    filters.diet = b.dataset.diet;
    $$('.diet button').forEach((x) => x.classList.toggle('on', x === b));
    moveDietInk();
    applyFilters();
  });
  $('#chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (chip) { $$('#chips .chip').forEach((c) => c.classList.toggle('on', c === chip)); document.getElementById(`cat-${chip.dataset.cat}`).scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' }); moveChipInk(); }
  });

  /* ---------- Category ink: one gold bar that glides under the active chip ---------- */
  // The spring lives in CSS (.chip-ink); this only measures and writes the target offsets.
  function moveChipInk() {
    const bar = $('#chips');
    if (!bar) return;
    let ink = $('.chip-ink', bar);
    if (!ink) { ink = document.createElement('i'); ink.className = 'chip-ink'; ink.setAttribute('aria-hidden', 'true'); bar.appendChild(ink); }
    const on = $('.chip.on:not([hidden])', bar);
    if (!on) { ink.classList.remove('on'); return; }
    ink.classList.add('on');
    if (matchMedia('(min-width:1280px)').matches) {
      // Vertical rail: a 2px gold edge at the chip's left.
      ink.style.width = '2px';
      ink.style.height = `${on.offsetHeight}px`;
      ink.style.transform = `translate(${on.offsetLeft}px,${on.offsetTop}px)`;
    } else {
      ink.style.width = `${on.offsetWidth}px`;
      ink.style.height = '2px';
      ink.style.transform = `translate(${on.offsetLeft}px,${on.offsetTop + on.offsetHeight - 2}px)`;
    }
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href^="#"]');
    const target = a && a.getAttribute('href').length > 1 && document.getElementById(a.getAttribute('href').slice(1));
    if (!target) return;
    e.preventDefault();
    target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  });

  /* ---------- Cart ---------- */
  function change(id, delta, sourceEl) {
    if (!orderable(id) || (delta > 0 && isOut(id))) return;
    const next = Math.min(25, Math.max(0, (cart[id] || 0) + delta));
    if (next) cart[id] = next; else delete cart[id];
    // updateCard replaces the pressed button, so measure it first.
    const from = delta > 0 && sourceEl && sourceEl.isConnected && !reduceMotion ? sourceEl.getBoundingClientRect() : null;
    saveCart();
    updateCard(id);
    renderCartUI();
    if (delta > 0) {
      if (from && from.width) LHM.fly(from, $('#cartBtn'), { label: ITEMS.get(id).icon });
      else LHM.pop($('#cartCount'), 1.4);
      LHM.haptic(12);
    }
    if (canSheet && sheet.matches(':popover-open') && sheet.dataset.id === id) renderDish(id);
    LHM.pop($(`.card[data-id="${CSS.escape(id)}"] .step b`), 1.45);
    if (canSheet && sheet.dataset.id === id) LHM.pop($('.step b', sheet), 1.45);
  }

  // The dish leaps into the cart: one implementation, LHM.fly (see motion.js).


  /* ---------- Dish sheet (Popover API: top layer, Esc and tap-outside close it) ---------- */
  const sheet = $('#dishSheet');
  const canSheet = !!sheet && typeof sheet.showPopover === 'function';
  function renderDish(id) {
    const it = ITEMS.get(id);
    const c = it && MENU.find((x) => x.id === it.cat);
    if (!c) return;
    const qty = cart[id] || 0;
    sheet.dataset.id = id;
    sheet.innerHTML = `<button class="icon-btn sheet-x" popovertarget="dishSheet" popovertargetaction="hide" aria-label="Close" autofocus><svg class="ic"><use href="#i-x"/></svg></button>
      <div class="sheet-ico" aria-hidden="true" style="--h:${hueOf(it.cat)}">${it.icon}</div>
      <p class="sheet-cat">${esc(c.name)}</p>
      <h2>${esc(it.name)}</h2>
      <div class="meta"><i class="dd ${it.diet}"></i><span>${DIET[it.diet]}</span>${it.best ? '<span class="tag">Bestseller</span>' : ''}</div>
      <p class="sheet-desc">${esc(it.desc || c.tagline)}</p>
      <div class="sheet-bot"><span class="price">${fmt(it.price)}</span>${isOut(id) ? '<span class="tag out">Unavailable</span>' : qty ? `<div class="step"><button data-sheet="dec" aria-label="Remove one">−</button><b>${qty}</b><button data-sheet="inc" aria-label="Add one">+</button></div>` : '<button class="add" data-sheet="inc">Add to order</button>'}</div>`;
  }
  // The card's icon morphs into the sheet's icon (a shared-element transition done by hand, so it never delays the DOM).
  function openDish(id, fromEl) {
    const it = ITEMS.get(id);
    if (!canSheet || !it || it.hide) return;
    const src = fromEl && $('.emoji', fromEl);
    const a = src && src.getBoundingClientRect();
    const wasOpen = sheet.matches(':popover-open');
    renderDish(id);
    if (!wasOpen) sheet.showPopover();
    if (wasOpen) return;
    const ico = $('.sheet-ico', sheet);
    if (a && a.width && ico) {
      const b = ico.getBoundingClientRect();
      LHM.play(ico, [{ transform: `translate(${a.left + a.width / 2 - (b.left + b.width / 2)}px,${a.top + a.height / 2 - (b.top + b.height / 2)}px) scale(${(a.width / b.width).toFixed(3)})` }, { transform: 'none' }], { spring: 'bounce' });
    }
    LHM.stagger($$('.sheet-cat, .sheet h2, .sheet .meta, .sheet-desc, .sheet-bot', sheet), [{ transform: 'translateY(1rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 140, gap: 50, spring: 'snap' });
  }
  if (canSheet) {
    sheet.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sheet]');
      if (b) change(sheet.dataset.id, b.dataset.sheet === 'inc' ? 1 : -1, b);
    });
    $('#menuRoot').addEventListener('keydown', (e) => {
      const top = e.target.closest && e.target.closest('[data-dish]');
      if (top && e.target === top && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDish(top.closest('.card').dataset.id, top); }
    });
  }
  $('#sigRow').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sig]');
    if (b) change(b.dataset.sig, 1, b);
  });

  $('#menuRoot').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) {
      const top = e.target.closest('[data-dish]');
      if (top) openDish(top.closest('.card').dataset.id, top);
      return;
    }
    const card = btn.closest('.card');
    change(card.dataset.id, btn.dataset.act === 'inc' ? 1 : -1, btn);
  });

  function renderCartUI() {
    const n = cartCount();
    const total = cartTotal();
    $('#cartCount').textContent = n;
    // The accessible name must contain the visible text ("Cart 0"), so screen-reader users and
    // voice-control users say what they see (WCAG 2.5.3).
    $('#cartBtn').setAttribute('aria-label', `Cart ${n} — open cart`);
    $('#barCount').textContent = n;
    $('#barTotal').textContent = fmt(total);
    const bar = $('#cartBar');
    const hideBar = n === 0 || $('#cartDrawer').classList.contains('open');
    if (hideBar) {
      if (!bar.hidden && !bar.dataset.ogHiding) LHM.hide(bar, () => { bar.hidden = true; }, { frames: [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(110%)' }], ms: 240 });
    } else if (bar.hidden) {
      delete bar.dataset.ogHiding; bar.getAnimations().forEach((a) => a.cancel()); bar.hidden = false;
    }
    // Never rebuild the checkout form while someone is typing in it.
    if ($('#cartDrawer').classList.contains('open') && !checkout) renderCartDrawer();
  }

  function renderCartDrawer() {
    const body = $('#cartBody');
    const foot = $('#cartFoot');
    const lines = cartLines();
    destroyPick();
    if (!lines.length) {
      checkout = false;
      body.innerHTML = '<div class="empty-cart"><span class="big">🛒</span><h3>Your cart is empty</h3><p>Add something delicious from the menu.</p></div>';
      foot.innerHTML = '<button class="btn primary" style="width:100%" data-close>Browse the menu</button>';
      return;
    }
    const outLines = lines.filter((l) => isOut(l.item.id));
    if (!checkout) {
      body.innerHTML = lines.map(({ item, qty }) => `
        <div class="line" data-id="${item.id}"><div class="emoji">${item.icon}</div>
          <div class="nm">${esc(item.name)}<small>${isOut(item.id) ? 'Sold out - please remove' : `${fmt(item.price)} each`}</small></div>
          <div class="step"><button data-act="dec" aria-label="Remove one">−</button><b>${qty}</b><button data-act="inc" aria-label="Add one">+</button></div>
          <strong>${fmt(item.price * qty)}</strong></div>`).join('');
      foot.innerHTML = `<div class="sum"><span>Total</span><strong>${fmt(cartTotal())}</strong></div>
        <button class="btn primary" style="width:100%" id="toCheckout" ${outLines.length ? 'disabled' : ''}>${outLines.length ? 'Remove sold-out items' : 'Checkout'}</button>`;
      return;
    }
    const profile = { n: '', p: '', em: '', addr: '', ...(store.get('profile', null) || {}) };
    body.innerHTML = `<button class="back" id="backCart">← Back to cart</button>
      <form class="form" id="coForm" novalidate>
        <div class="field" id="fName"><label for="coName">Your name</label><input id="coName" maxlength="40" autocomplete="name" value="${esc(profile.n)}" placeholder="e.g. Anita"><div class="msg"></div></div>
        <div class="field" id="fPhone"><label for="coPhone">Mobile number</label><input id="coPhone" inputmode="tel" maxlength="14" autocomplete="tel" value="${esc(profile.p)}" placeholder="10-digit number"><div class="msg"></div></div>
        <div class="field" id="fEmail"><label for="coEmail">Email (optional)</label><input id="coEmail" type="email" inputmode="email" maxlength="80" autocomplete="email" value="${esc(profile.em || '')}" placeholder="you@example.com"><div class="msg"></div><small class="hint">We email you a confirmation when your order is accepted and your invoice when it is complete.</small></div>
        <div class="field"><label>Service</label><div class="seg three" id="svcSeg"><button type="button" data-v="dine" class="${service === 'dine' ? 'on' : ''}">🍽️ Dine-in</button><button type="button" data-v="take" class="${service === 'take' ? 'on' : ''}">🥡 Takeaway</button><button type="button" data-v="deliver" class="${service === 'deliver' ? 'on' : ''}">🛵 Delivery</button></div></div>
        <div class="field" id="fTable" ${service === 'dine' ? '' : 'hidden'}><label for="coTable">Table (optional)</label><select id="coTable"><option value="">Select table</option><optgroup label="Ground floor">${[1, 2, 3, 4, 5].map((n) => `<option value="G${n}">G${n}</option>`).join('')}</optgroup><optgroup label="First floor">${Array.from({ length: 15 }, (_, i) => `<option value="F${i + 1}">F${i + 1}</option>`).join('')}</optgroup></select></div>
        <div id="fDeliver" ${service === 'deliver' ? '' : 'hidden'}>
          <div class="geo-box" id="geoBox" role="status" aria-live="polite"></div>
          <div id="delivMore">
            <div class="lh-map" id="pickMap" hidden></div>
            <div class="geo-actions"><button type="button" class="btn ghost sm" id="geoBtn">📍 Use my current location</button></div>
            <div class="field" id="fAddr"><label for="coAddr">Delivery address</label><textarea id="coAddr" rows="2" maxlength="200" autocomplete="street-address" placeholder="House / flat no., street, landmark">${esc(profile.addr || '')}</textarea><div class="msg"></div><small class="hint">Delivery is free within ${LH.FREE_KM} km, ${fmt(LH.RATE_MID)}/km from ${LH.FREE_KM} to ${LH.MID_KM} km and ${fmt(LH.RATE_FAR)}/km beyond ${LH.MID_KM} km (up to ${LH.DELIVERY_KM} km). Tap the map or drag the pin to fine-tune the spot.</small></div>
          </div>
        </div>
        <div class="field"><label for="coNote">Note for the kitchen (optional)</label><textarea id="coNote" rows="2" maxlength="140" placeholder="Less spicy, no onion..."></textarea></div>
        <div class="field"><label>Payment</label><div class="seg" id="paySeg"><button type="button" data-v="upi" class="${payMethod === 'upi' ? 'on' : ''}">📲 Pay by UPI</button><button type="button" data-v="counter" id="payCounter" class="${payMethod === 'counter' ? 'on' : ''}">${service === 'deliver' ? '💵 Cash on delivery' : '💵 Pay at counter'}</button></div></div>
        <div class="field" id="fCoupon"><label for="coCoupon">Coupon code (optional)</label><div class="cp-row"><input id="coCoupon" maxlength="16" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Enter code" value="${esc(cpn.code)}"><button type="button" class="btn ghost sm" id="cpApply">Apply</button></div><div class="msg" id="cpMsg" role="status" aria-live="polite"></div><div class="cp-chips" id="cpChips"></div></div>
      </form>`;
    foot.innerHTML = `<div class="fee-row" id="feeRow" hidden></div><div class="sum"><span>To pay</span><strong id="toPay">${fmt(cartTotal())}</strong></div><button class="btn primary" style="width:100%" id="placeOrder">Place order</button>`;
    if (service === 'deliver') enterDelivery(); else updatePlaceBtn();
    showCoupon(); updatePay(); loadChips();
  }

  // Cart <-> checkout is a content swap inside the drawer: the new step staggers in.
  function animateStep() {
    const body = $('#cartBody'), foot = $('#cartFoot');
    if (body) LHM.stagger([...body.children], [{ transform: 'translateX(2.2rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 40, gap: 40, max: 10, spring: 'snap' });
    if (foot) LHM.rise(foot);
  }

  $('#cartDrawer').addEventListener('click', (e) => {
    const t = e.target;
    const act = t.closest('[data-act]');
    if (act) { change(act.closest('.line').dataset.id, act.dataset.act === 'inc' ? 1 : -1); return; }
    if (t.closest('#toCheckout')) { checkout = true; renderCartDrawer(); animateStep(); }
    else if (t.closest('#backCart')) { checkout = false; renderCartDrawer(); animateStep(); }
    else if (t.closest('#svcSeg button')) setService(t.closest('button').dataset.v);
    else if (t.closest('[data-switch]')) setService(t.closest('[data-switch]').dataset.switch);
    else if (t.closest('#geoBtn')) locate();
    else if (t.closest('#paySeg button')) {
      payMethod = t.closest('button').dataset.v; store.set('pay', payMethod);
      $$('#paySeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === payMethod));
    } else if (t.closest('#cpApply')) applyCode($('#coCoupon').value);
    else if (t.closest('[data-cp]')) applyCode(t.closest('[data-cp]').dataset.cp);
    else if (t.closest('#placeOrder')) placeOrder();
  });
  $('#cartDrawer').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'coCoupon') { e.preventDefault(); applyCode(e.target.value); } });
  $('#cartDrawer').addEventListener('input', (e) => { if (e.target.id === 'coPhone') syncCoupon(); });

  /* ---------- Delivery: location, 5 km check and map pin ---------- */
  const DEL_MSG = "We don't offer online delivery right now, but we're working to fulfil your request soon.";
  const deliverOk = () => !!LH.getCfg().del && geoState !== 'locating' && !!geo && LH.inRange(geo.lat, geo.lng);
  const deliveryQuote = () => (service === 'deliver' && geo && LH.inRange(geo.lat, geo.lng) ? LH.deliveryFee(LH.fromShopKm(geo.lat, geo.lng)) : null);
  const feeText = (fee) => (fee ? fmt(fee) : 'Free');

  /* ---------- Coupon: the relay Worker checks the code and enforces it again when the order is placed; this only shows the result ---------- */
  const cpn = { code: '', res: null, key: '', msg: '', chips: [], chipsAt: 0 };
  let retryId = '', retrySig = '', cpTimer = 0, cpSeq = 0;
  const phoneNow = () => ($('#coPhone') ? $('#coPhone').value.replace(/[^\d+]/g, '') : '');
  const cpKey = () => JSON.stringify([cpn.code, cart, service, phoneNow(), service === 'deliver' && geo ? [geo.lat, geo.lng] : 0]);
  const couponDisc = () => (cpn.res && cpn.key === cpKey() ? cpn.res.disc : 0);
  function showCoupon() {
    const m = $('#cpMsg');
    if (!m) return;
    m.textContent = cpn.msg;
    m.classList.toggle('ok', !!couponDisc());
    $('#fCoupon').classList.toggle('err', !!cpn.msg && !cpn.res && !/^Checking/.test(cpn.msg));
    const chips = $('#cpChips');
    if (chips) chips.innerHTML = cpn.chips.filter((c) => c.code !== cpn.code).map((c) => `<button type="button" class="cp-chip" data-cp="${esc(c.code)}"><b>${esc(c.code)}</b> <span>${esc(c.lbl)}</span></button>`).join('');
  }
  async function checkCoupon() {
    const key = cpKey(), seq = ++cpSeq;
    if (!cpn.code) { cpn.res = null; cpn.msg = ''; cpn.key = key; showCoupon(); updatePay(); return; }
    cpn.msg = 'Checking your coupon...'; showCoupon();
    const r = await LH.couponCheck({ cp: cpn.code, it: Object.entries(cart), svc: service, p: phoneNow(), ...(geo ? { lat: geo.lat, lng: geo.lng } : {}) });
    if (seq !== cpSeq) return;
    cpn.key = key;
    cpn.res = r.ok ? { disc: r.disc, lbl: r.lbl } : null;
    cpn.msg = r.ok ? `${cpn.code} applied. You save ${fmt(r.disc)}.` : (r.reason || 'This coupon cannot be used');
    showCoupon(); updatePay();
  }
  // A changed cart, service, location or phone number needs a fresh answer (the rules depend on them).
  function syncCoupon() {
    if (!cpn.code || !$('#coCoupon') || cpn.key === cpKey()) return;
    clearTimeout(cpTimer);
    cpTimer = setTimeout(() => { checkCoupon().catch(() => {}); }, 500);
  }
  function loadChips() {
    if (Date.now() - cpn.chipsAt < 60000) return;
    cpn.chipsAt = Date.now();
    LH.listPublicCoupons().then((list) => { cpn.chips = list; showCoupon(); });
  }
  function applyCode(code) {
    cpn.code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);
    const input = $('#coCoupon');
    if (input) input.value = cpn.code;
    cpn.res = null; cpn.key = '';
    if (cpn.code && cpn.code.length < 4) { cpn.msg = 'Coupon codes have at least 4 letters or digits'; showCoupon(); updatePay(); return; }
    checkCoupon().catch(() => {});
  }

  function updatePay() {
    const pay = $('#toPay');
    if (!pay) return;
    const fee = deliveryQuote();
    const disc = couponDisc();
    pay.textContent = fmt(cartTotal() + (fee || 0) - disc);
    const row = $('#feeRow');
    if (row) {
      row.hidden = fee === null && !disc;
      row.innerHTML = `${fee === null ? '' : `<div class="fr"><span>Items ${fmt(cartTotal())}</span><span>Delivery <b>${feeText(fee)}</b></span></div>`}${disc ? `<div class="fr"><span>Coupon ${esc(cpn.code)}</span><span><b>−${fmt(disc)}</b></span></div>` : ''}`;
    }
    syncCoupon();
  }

  function updatePlaceBtn() {
    const b = $('#placeOrder');
    if (!b || b.dataset.busy) return;
    const blocked = service === 'deliver' && !deliverOk();
    b.disabled = blocked;
    if (!blocked) b.textContent = 'Place order';
    else if (!LH.getCfg().del) b.textContent = 'Delivery unavailable';
    else if (geoState === 'locating') b.textContent = 'Finding your location...';
    else b.textContent = geo ? 'Delivery unavailable' : 'Set delivery location';
  }

  function renderGeo() {
    const box = $('#geoBox');
    if (!box) return;
    const cfg = LH.getCfg();
    const more = $('#delivMore');
    if (more) more.hidden = !cfg.del;
    const switchBtn = '<button type="button" class="btn ghost sm" data-switch="take">Order for takeaway instead</button>';
    const km = geo ? LH.fromShopKm(geo.lat, geo.lng) : 0;
    const fuzz = geo && geo.src === 'gps' && geo.acc > 300 ? ` Your location is approximate (about ${geo.acc >= 1000 ? `${(geo.acc / 1000).toFixed(1)} km` : `${geo.acc} m`}), so drag the pin to your exact spot.` : '';
    let kind, html;
    if (!cfg.del) { kind = 'bad'; html = `<b>🛵 Delivery isn't available right now</b><span>${esc(DEL_MSG)} Please choose dine-in or takeaway.</span>${switchBtn}`; }
    else if (geoState === 'locating') { kind = 'info'; html = '<b>📡 Finding your location...</b><span>Please allow location access when your browser asks.</span>'; }
    else if (geo && km <= LH.DELIVERY_KM) { kind = 'ok'; html = `<b>✅ Great, we deliver to you!</b><span>You are ${km.toFixed(1)} km from the cafe. Delivery: <b>${feeText(LH.deliveryFee(km))}</b>${LH.deliveryFee(km) ? '' : ` (free within ${LH.FREE_KM} km)`}.${esc(fuzz)}</span>`; }
    else if (geo) { kind = 'bad'; html = `<b>📍 You are ${km.toFixed(1)} km away</b><span>${esc(DEL_MSG)}${esc(fuzz)}</span>${switchBtn}`; }
    else if (geoState === 'denied' || geoState === 'error') { kind = 'warn'; html = `<b>📍 We need your location</b><span>${esc(geoNote)}</span>`; }
    else { kind = 'info'; html = `<b>📍 Share your location</b><span>We check that your address is within ${LH.DELIVERY_KM} km of the cafe and show the delivery fee before you order.</span>`; }
    box.className = `geo-box ${kind}`;
    box.innerHTML = html;
    updatePay();
    updatePlaceBtn();
  }

  function setGeo(lat, lng, acc, src, view) {
    ++locReq; // a fresh pin or fix cancels any pending request
    geo = { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, acc: acc || 0, src, ts: Date.now() };
    geoState = 'ok';
    store.set('geo', geo);
    if (pickCtl) pickCtl.setPin(geo.lat, geo.lng, { view });
    renderGeo();
  }

  function locate() {
    if (!navigator.geolocation) {
      geoState = 'error'; geoNote = 'This browser cannot share your location. Tap the map to drop a pin on your address.';
      renderGeo(); return;
    }
    const id = ++locReq;
    geoState = 'locating'; renderGeo();
    navigator.geolocation.getCurrentPosition((p) => {
      if (id !== locReq) return;
      setGeo(p.coords.latitude, p.coords.longitude, Math.round(p.coords.accuracy || 0), 'gps', true);
    }, (err) => {
      if (id !== locReq) return;
      geoState = err && err.code === 1 ? 'denied' : 'error';
      geoNote = err && err.code === 1 ? 'Location access is blocked. Allow it in your browser settings, or tap the map to drop a pin on your address.'
        : err && err.code === 3 ? 'Getting your location took too long. Try again, or tap the map to drop a pin on your address.'
          : 'Your location is unavailable right now. Try again, or tap the map to drop a pin on your address.';
      renderGeo();
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  function destroyPick() {
    pickToken++;
    if (pickCtl) { try { pickCtl.destroy(); } catch (e) { /* already gone */ } pickCtl = null; }
  }

  async function mountPick() {
    const el = $('#pickMap');
    if (!el || pickCtl || !LH.getCfg().del) return;
    const token = ++pickToken;
    el.hidden = false;
    try {
      const ctl = await window.LHMap.create(el, { pick: true, pan: false, onPick: (lat, lng) => setGeo(lat, lng, 0, 'pin') });
      if (token !== pickToken || !document.body.contains(el)) { ctl.destroy(); return; }
      pickCtl = ctl;
      if (geo) ctl.setPin(geo.lat, geo.lng, { view: true });
    } catch (e) {
      if (token === pickToken) el.hidden = true; // the map is optional: GPS still works without it
    }
  }

  function enterDelivery() {
    renderGeo();
    if (!LH.getCfg().del) return;
    mountPick();
    if (!geo && geoState !== 'locating') locate();
  }

  function setService(v) {
    if (!['dine', 'take', 'deliver'].includes(v)) return;
    service = v; store.set('svc', service);
    $$('#svcSeg button').forEach((b) => b.classList.toggle('on', b.dataset.v === service));
    const t = $('#fTable'); if (t) t.hidden = service !== 'dine';
    const d = $('#fDeliver'); if (d) d.hidden = service !== 'deliver';
    const pc = $('#payCounter'); if (pc) pc.textContent = service === 'deliver' ? '💵 Cash on delivery' : '💵 Pay at counter';
    if (service === 'deliver') enterDelivery(); else { destroyPick(); updatePay(); updatePlaceBtn(); }
  }

  /* ---------- Drawers ---------- */
  let lastFocus = null;
  function openDrawer(id) {
    closeDrawers(true);
    lastFocus = document.activeElement;
    const d = $(`#${id}`);
    d.inert = false;
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    $('#scrim').hidden = false;
    document.body.style.overflow = 'hidden';
    if (id === 'cartDrawer') { checkout = false; renderCartDrawer(); renderCartUI(); }
    if (id === 'ordersDrawer') { renderOrders(); $('#ordersDot').hidden = true; }
    if (id === 'eventsDrawer') { if (!evOn()) evView = 'mine'; renderEvents(); $('#eventsDot').hidden = true; }
    if (id === 'perksDrawer') { renderPerks(); $('#perksDot').hidden = true; }
    const targets = $$('.drawer-body > *, .drawer > footer', d);
    targets.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    LHM.stagger(targets, [{ transform: 'translateY(.5rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 0, gap: 40, max: 8, spring: 'snap' });
    setTimeout(() => { const f = $('button, input', d); if (f) f.focus(); }, 80);
  }
  function closeDrawers(silent) {
    $$('.drawer.open').forEach((d) => { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); d.inert = true; });
    $('#scrim').hidden = true;
    document.body.style.overflow = '';
    destroyPick();
    if (!silent) { renderCartUI(); if (lastFocus && lastFocus.focus) lastFocus.focus(); }
  }
  $('#scrim').addEventListener('click', () => closeDrawers());
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => closeDrawers()));
  $('#cartDrawer').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeDrawers(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeModal(); closeTrack(); closeDrawers(); return; }
    if (e.key !== 'Tab') return;
    // Keep Tab inside the open modal or the tracking view (focus trap).
    const box = !$('#modal').hidden ? $('#modalCard') : !$('#trackView').hidden ? $('#trackView') : null;
    if (!box) return;
    const items = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', box)
      .filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    const inside = box.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); first.focus(); }
  });
  // The checkout and booking forms have no submit action (CSP form-action 'none'); stop Enter from trying to submit them.
  document.addEventListener('submit', (e) => { if (e.target && (e.target.id === 'coForm' || e.target.id === 'evForm')) e.preventDefault(); });
  $('#cartBtn').addEventListener('click', () => openDrawer('cartDrawer'));
  $('#cartBarBtn').addEventListener('click', () => openDrawer('cartDrawer'));
  $('#ordersBtn').addEventListener('click', () => openDrawer('ordersDrawer'));
  $('#heroOrders').addEventListener('click', () => openDrawer('ordersDrawer'));

  /* ---------- Modal ---------- */
  function openModal(html) {
    const m = $('#modal');
    delete m.dataset.ogHiding;
    m.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    $('#modalCard').innerHTML = html;
    m.hidden = false;
    document.body.style.overflow = 'hidden';
    const f = $('#modalCard button'); if (f) f.focus();
  }
  // Closing plays a short reverse of the enter, then hides (re-opening mid-exit wins).
  function closeModal() {
    const m = $('#modal');
    rate = null;
    if (m.hidden || m.dataset.ogHiding) return;
    LHM.hide(m, () => { m.hidden = true; if (!$('.drawer.open')) document.body.style.overflow = ''; }, { frames: [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98) translateY(.5rem)' }], ms: 220 });
  }
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-modal-close]')) closeModal(); });

  /* ---------- Placing an order ---------- */
  function setErr(fieldId, msg) {
    const f = $(`#${fieldId}`);
    f.classList.toggle('err', !!msg);
    $('.msg', f).textContent = msg || '';
  }

  async function placeOrder() {
    const cfg = LH.getCfg();
    if (!cfg.open) { toast('The kitchen is closed right now.', 'bad'); return; }
    const name = LH.clean($('#coName').value, 40);
    const phone = $('#coPhone').value.replace(/[^\d+]/g, '');
    setErr('fName', name ? '' : 'Please enter your name');
    const digits = phone.replace(/\D/g, '');
    setErr('fPhone', digits.length >= 10 && digits.length <= 13 ? '' : 'Enter a valid mobile number');
    const em = LH.clean($('#coEmail').value, 80).toLowerCase();
    const emOk = !em || /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(em);
    setErr('fEmail', emOk ? '' : 'Enter a valid email or leave it blank');
    if (!name || digits.length < 10 || digits.length > 13 || !emOk) return;
    let addr = '';
    if (service === 'deliver') {
      if (!cfg.del) { toast(DEL_MSG, 'bad'); return; }
      addr = LH.clean($('#coAddr').value, 200);
      setErr('fAddr', addr.length >= 8 ? '' : 'Enter your full address (house or flat, street, landmark)');
      if (!geo || !LH.inRange(geo.lat, geo.lng)) { toast(geo ? DEL_MSG : 'Please share your location or drop a pin on the map first.', 'bad'); return; }
      if (addr.length < 8) { $('#coAddr').focus(); return; }
    }
    if (cartLines().some((l) => isOut(l.item.id))) { toast('Please remove sold-out items.', 'bad'); checkout = false; renderCartDrawer(); return; }
    if (Date.now() - lastPlaced < 15000) { toast('Please wait a few seconds before placing another order.', 'bad'); return; }

    const btn = $('#placeOrder');
    btn.disabled = true;
    btn.dataset.busy = '1';
    btn.textContent = 'Sending securely...';
    const fail = (msg) => { toast(msg, 'bad'); delete btn.dataset.busy; btn.disabled = false; updatePlaceBtn(); };
    // A typed coupon must be confirmed first, so the price never changes after the customer taps Place order.
    const typed = LH.clean(($('#coCoupon') || {}).value, 16).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (typed !== cpn.code) { applyCode(typed); fail('Check your coupon, then place the order.'); return; }
    if (cpn.code) {
      if (cpn.key !== cpKey()) { clearTimeout(cpTimer); await checkCoupon().catch(() => {}); }
      if (!couponDisc()) { fail(cpn.msg && !/^Checking/.test(cpn.msg) ? cpn.msg : 'That coupon cannot be used. Clear it to place the order.'); return; }
    }
    const draft = {
      n: name, p: phone, em, nt: $('#coNote').value, pay: payMethod, svc: service, tbl: service === 'dine' ? $('#coTable').value : '',
      it: Object.entries(cart),
      ...(service === 'deliver' ? { addr, lat: geo.lat, lng: geo.lng } : {}),
      // The same id is reused if the request is repeated, so a dropped connection cannot use the coupon twice.
      ...(cpn.code ? { cp: cpn.code, id: retryId || (retryId = LH.newOrderId()) } : {})
    };
    if (cpn.code && retrySig !== JSON.stringify([cpKey(), name, phone, em, addr, payMethod, $('#coNote').value, $('#coTable') ? $('#coTable').value : ''])) {
      retrySig = JSON.stringify([cpKey(), name, phone, em, addr, payMethod, $('#coNote').value, $('#coTable') ? $('#coTable').value : '']);
      draft.id = retryId = LH.newOrderId();
    }
    try {
      const order = await LH.publishOrder(draft);
      retryId = '';
      cpn.code = ''; cpn.res = null; cpn.key = ''; cpn.msg = '';
      lastPlaced = Date.now();
      store.set('lastPlaced', lastPlaced);
      store.set('profile', { n: name, p: phone, em, addr: service === 'deliver' ? addr : (store.get('profile', {}).addr || '') });
      orders.unshift({ ...order, status: 'pending', statusTs: 0, reason: '', payVerified: false, seen: true });
      saveOrders();
      cart = {}; saveCart();
      $$('.card').forEach((c) => updateCard(c.dataset.id));
      closeDrawers(true);
      renderCartUI();
      showSuccess(orders[0]);
    } catch (err) {
      if (err && err.coupon) { retryId = ''; cpn.res = null; cpn.msg = err.reason || 'That coupon cannot be used'; showCoupon(); updatePay(); }
      toast(err && err.coupon ? (err.reason || 'That coupon cannot be used.') : 'Could not place the order. Please try again.', 'bad');
      delete btn.dataset.busy;
      btn.disabled = false;
      updatePlaceBtn();
    }
  }

  // The code is only meaningful until the order is closed; it is also emailed when the customer gave an address.
  const otpBox = (o) => (o.svc === 'deliver' && LH.validOtp(o.otp) && !['completed', 'rejected'].includes(o.status)
    ? `<div class="otp-box" role="group" aria-label="Delivery code"><small>Your delivery code</small><b>${esc(o.otp)}</b><span>Give it to the delivery partner only when you receive your order.${o.em ? ' We also emailed it to you.' : ''}</span></div>` : '');

  /* ---------- Background alerts (Web Push) ---------- */
  const pushBox = (id) => {
    const p = LH.pushPermission();
    if (p === 'unsupported') return window.LH_PUSH && window.LH_PUSH.key && /iP(hone|ad|od)/.test(navigator.userAgent) && !navigator.standalone
      ? '<p class="push-note">On iPhone, add this app to your Home Screen (Share, then Add to Home Screen) to get alerts when this page is closed.</p>' : '';
    if (p === 'denied') return '<p class="push-note">Alerts are blocked for this site. Turn notifications on in your browser settings to get them.</p>';
    return `<div class="push-box" id="pushBox"><span>\u{1F514} Get alerts on this device, even when this page is closed.</span>${p === 'granted' ? '' : '<button class="btn primary sm" id="pushOn">Turn on alerts</button>'}</div>`;
  };
  function pushWire(id) {
    const box = $('#pushBox');
    if (!box) return;
    const say = (r) => { box.innerHTML = `<span>${{ on: '\u{1F514} Alerts are on. We will tell you when the status changes.', denied: 'Alerts are blocked in your browser settings.', error: 'Could not turn on alerts right now.' }[r] || 'Alerts are off.'}</span>`; };
    if (LH.pushPermission() === 'granted') { box.innerHTML = '<span>Turning on alerts...</span>'; LH.pushEnable('shop', id, false).then(say); }
    const b = $('#pushOn');
    if (b) b.addEventListener('click', async () => { b.disabled = true; say(await LH.pushEnable('shop', id, true)); });
  }
  // Tapping a notification brings the right drawer up (a cold start arrives with the hash instead).
  // Every device is asked once (the browser only allows this from a tap); once allowed, each order and booking registers itself.
  const activeIds = () => [...orders.filter((o) => !['completed', 'rejected'].includes(o.status)).map((o) => o.id), ...events.filter((e) => ['pending', 'confirmed'].includes(e.status)).map((e) => e.id)];
  const syncPush = () => { if (LH.pushPermission() === 'granted') activeIds().forEach((id) => LH.pushEnable('shop', id, false)); };
  function initPush() {
    const bar = $('#pushBar');
    const show = () => {
      const hide = LH.pushPermission() !== 'default' || Date.now() - store.get('pushBarX', 0) < 3 * 864e5;
      if (!hide) { if (bar.dataset.ogHiding) { delete bar.dataset.ogHiding; bar.getAnimations().forEach((a) => a.cancel()); } bar.hidden = false; }
      else if (!bar.hidden && !bar.dataset.ogHiding) LHM.hide(bar, () => { bar.hidden = true; }, { frames: [{ opacity: 1, transform: 'translate(-50%,0)' }, { opacity: 0, transform: 'translate(-50%,1rem)' }], ms: 240 });
    };
    show();
    $('#pushBarOn').addEventListener('click', async () => {
      const p = await LH.pushAllow();
      toast(p === 'granted' ? 'Alerts are on. We will tell you when your order changes.' : p === 'denied' ? 'Alerts are blocked in your browser settings.' : 'Alerts were not turned on.', p === 'granted' ? 'ok' : 'bad');
      show();
      syncPush();
    });
    $('#pushBarX').addEventListener('click', () => { store.set('pushBarX', Date.now()); show(); });
    syncPush();
  }
  const goTo = (h) => { if (h === '#orders') openDrawer('ordersDrawer'); else if (h === '#events') openDrawer('eventsDrawer'); };
  if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => goTo(e.data && e.data.lhGo));

  function showSuccess(o) {
    const pay = o.pay === 'upi'
      ? `<div class="upi-box"><small>Pay to this phone number</small><b id="upiPhone">${esc(UPI.phone)}</b><button type="button" class="btn primary" id="copyUpi">Copy number</button></div>`
      : `<div class="pay-note">${o.svc === 'deliver' ? `Please keep <b>${fmt(o.total)}</b> in cash ready for the delivery partner.` : 'Please pay at the counter when you collect or finish your meal.'}</div>`;
    const title = o.pending ? 'Order queued on this device' : 'Order placed 🎉';
    const lead = o.pending
      ? `Your order ID is <span class="oid">${esc(o.id)}</span>. It will be sent to the kitchen automatically when your connection returns.`
      : `Your order ID is <span class="oid">${esc(o.id)}</span>. Keep this page open to see live status.${o.svc === 'deliver' ? ' When your order is out for delivery you can follow it live on the map.' : ''}`;
    openModal(`<div class="lhm-seal" aria-hidden="true"><svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="24"/><path d="M15 27l7.5 7.5L37 20"/></svg></div><h2 id="modalTitle">${title}</h2>
      <p style="color:var(--muted)">${lead}</p>
      ${o.disc ? `<div class="verify ok">🏷️ Coupon ${esc(o.cp)} saved you ${fmt(o.disc)}. You pay ${fmt(o.total)}.</div>` : ''}
      ${cancelBox(o, true)}
      ${otpBox(o)}
      ${pay}
      ${pushBox(o.id)}
      <div class="row-btns"><button class="btn ghost" id="trackNow">Track my order</button><button class="btn ghost" data-modal-close>Keep browsing</button></div>`);
    pushWire(o.id);
    LHM.sequence('celebrate', $('#modalCard'));
    $('#trackNow').addEventListener('click', () => { closeModal(); openDrawer('ordersDrawer'); });
    const copy = $('#copyUpi');
    if (copy) copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(UPI.phone); toast('Number copied. Paste it in your UPI app.', 'ok'); } catch (err) { toast(`Pay to ${UPI.phone}`); }
    });
    cxSync();
  }

  /* ---------- Cancel within 5 minutes, with a live countdown. After that the customer has to phone the cafe. ---------- */
  const CX = LH.CANCEL;
  const CX_C = 2 * Math.PI * 19;
  const shopPhone = () => (window.LHMail && window.LHMail.CAFE && window.LHMail.CAFE.phone) || '';
  const canCancel = (o) => CX.FROM.includes(o.status) && LH.cancelLeft(o) > 0;
  const mmss = (ms) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const cxLevel = (ms) => (ms > 60000 ? 'ok' : ms > 20000 ? 'warn' : 'low');
  const cxOffset = (ms) => (CX_C * (1 - ms / CX.MS)).toFixed(2);
  const callLink = () => { const t = shopPhone(); return t ? `<a href="tel:${esc(t)}">${esc(t)}</a>` : 'the cafe'; };

  function cancelBox(o, intro) {
    if (['completed', 'rejected'].includes(o.status)) return '';
    if (canCancel(o)) {
      const left = LH.cancelLeft(o);
      return `<div class="cx${intro ? ' cx-intro' : ''}" data-cx="${esc(o.id)}" data-lvl="${cxLevel(left)}">
        <div class="cx-ring" aria-hidden="true"><svg viewBox="0 0 44 44"><circle class="cx-track" cx="22" cy="22" r="19"/><circle class="cx-bar" cx="22" cy="22" r="19" stroke-dasharray="${CX_C.toFixed(2)}" stroke-dashoffset="${cxOffset(left)}"/></svg><b class="cx-time">${mmss(left)}</b></div>
        <div class="cx-txt"><strong>Changed your mind?</strong><span>You can cancel this order for the next <b role="timer" data-cxleft="${esc(o.id)}">${mmss(left)}</b>.</span></div>
        <button type="button" class="btn cx-btn" data-cancel="${esc(o.id)}">Cancel order</button></div>`;
    }
    const why = CX.FROM.includes(o.status) ? 'The 5-minute cancel window has closed.' : 'Your order is already being prepared.';
    return `<div class="cx cx-call"><span class="cx-ico" aria-hidden="true">📞</span><div class="cx-txt"><strong>Need to cancel?</strong><span>${why} Please call the cafe on ${callLink()}.</span></div></div>`;
  }

  let cxTimer = 0;
  function cxTick() {
    const live = $$('[data-cx], [data-cxleft]').filter((el) => el.offsetParent !== null);
    if (!live.length) { clearInterval(cxTimer); cxTimer = 0; return; }
    live.forEach((el) => {
      const id = el.dataset.cx || el.dataset.cxleft;
      const o = orders.find((x) => x.id === id);
      if (!o) return;
      const left = LH.cancelLeft(o);
      if (el.dataset.cx) {
        if (left <= 0 || !CX.FROM.includes(o.status)) { el.outerHTML = cancelBox(o); return; }
        el.dataset.lvl = cxLevel(left);
        $('.cx-bar', el).style.strokeDashoffset = cxOffset(left);
        $('.cx-time', el).textContent = mmss(left);
      } else el.textContent = mmss(left);
    });
    const confirm = $('#cxConfirm');
    if (confirm && !$('#modal').hidden) {
      const o = orders.find((x) => x.id === confirm.dataset.id);
      if (o && !canCancel(o) && !confirm.dataset.busy) showCancelClosed(o);
    }
  }
  function cxSync() { if (!cxTimer && $('[data-cx], [data-cxleft]')) cxTimer = setInterval(cxTick, 250); }

  function askCancel(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) return;
    if (!canCancel(o)) { showCancelClosed(o); return; }
    openModal(`<div class="cx-confirm" id="cxConfirm" data-id="${esc(o.id)}">
      <div class="cx-warn" aria-hidden="true">⚠️</div>
      <h2 id="modalTitle">Cancel this order?</h2>
      <p>Order <span class="oid">${esc(o.id)}</span> (${fmt(o.total)}) will be cancelled and the kitchen is told straight away. You have <b data-cxleft="${esc(o.id)}">${mmss(LH.cancelLeft(o))}</b> left to change your mind.</p>
      ${o.pay === 'upi' ? '<p>Already paid by UPI? Please call the cafe about your refund.</p>' : ''}
      <div class="row-btns"><button class="btn primary" data-modal-close>Keep my order</button><button class="btn cx-danger" data-cx-yes="${esc(o.id)}">Yes, cancel order</button></div></div>`);
    cxSync();
  }

  function showCancelClosed(o, refused) {
    openModal(`<div class="cx-closed">
      <div class="cx-phone" aria-hidden="true">📞</div>
      <h2 id="modalTitle">Please call us to cancel</h2>
      <p>${refused ? 'This order can no longer be cancelled online, the kitchen may have just started on it.' : `The 5-minute cancel window for order <span class="oid">${esc(o.id)}</span> has closed.`} To cancel it, please call the cafe${shopPhone() ? ` on <b>${esc(shopPhone())}</b>` : ''}.</p>
      <div class="row-btns">${shopPhone() ? `<a class="btn primary" href="tel:${esc(shopPhone())}">📞 Call the cafe</a>` : ''}<button class="btn ghost" data-modal-close>Close</button></div></div>`);
  }

  function showCancelled(o) {
    openModal(`<div class="cx-done">
      <div class="cx-check-wrap"><svg class="cx-check" viewBox="0 0 52 52" aria-hidden="true"><circle cx="26" cy="26" r="24"/><path d="M18 18l16 16M34 18L18 34"/></svg></div>
      <h2 id="modalTitle">Order cancelled</h2>
      <p>Order <span class="oid">${esc(o.id)}</span> has been cancelled and the kitchen has been told. Nothing will be prepared.</p>
      ${o.pay === 'upi' ? '<p>Already paid by UPI? Please call the cafe about your refund.</p>' : ''}
      <div class="row-btns"><button class="btn primary" data-modal-close>Done</button><button class="btn ghost" data-cx-again="${esc(o.id)}">🔁 Order again</button></div></div>`);
  }

  async function doCancel(id) {
    const o = orders.find((x) => x.id === id);
    const btn = $('[data-cx-yes]');
    if (!o || !btn || btn.dataset.busy) return;
    if (!canCancel(o)) { showCancelClosed(o); return; }
    btn.dataset.busy = '1';
    $('#cxConfirm').dataset.busy = '1';
    btn.disabled = true;
    btn.textContent = 'Cancelling...';
    try {
      const ts = await LH.cancelOrder(o);
      o.status = 'rejected'; o.statusTs = ts; o.reason = CX.REASON;
      delete o.otp;
      saveOrders();
      riders.delete(id);
      if ($('#ordersDrawer').classList.contains('open')) renderOrders();
      if (trackId === id) { drawRider(); renderTrack(); }
      showCancelled(o);
    } catch (err) {
      if (err && err.code === 'permission-denied') showCancelClosed(o, true);
      else {
        toast('Could not reach the server. Please try again, or call the cafe.', 'bad');
        delete btn.dataset.busy;
        delete $('#cxConfirm').dataset.busy;
        btn.disabled = false;
        btn.textContent = 'Yes, cancel order';
      }
    }
  }

  document.addEventListener('click', (e) => {
    const ask = e.target.closest('[data-cancel]');
    if (ask) { askCancel(ask.dataset.cancel); return; }
    const yes = e.target.closest('[data-cx-yes]');
    if (yes) { doCancel(yes.dataset.cxYes); return; }
    const again = e.target.closest('[data-cx-again]');
    if (again) { closeModal(); reorder(again.dataset.cxAgain); }
  });

  /* ---------- My orders ---------- */
  const FLOW = ['pending', 'accepted', 'cooking', 'ready', 'completed'];
  const FLOW_DELIVERY = ['pending', 'accepted', 'cooking', 'ready', 'out', 'completed'];
  const FLOW_ICON = { pending: '📥', accepted: '👍', cooking: '🔥', ready: '🛎️', out: '🛵', completed: '✅' };
  const ago = (ms) => (ms < 10000 ? 'just now' : ms < 60000 ? `${Math.round(ms / 1000)} s ago` : `${Math.round(ms / 60000)} min ago`);
  const riderInfo = (o) => {
    const r = riders.get(o.id);
    if (!r || o.status !== 'out') return null;
    const km = LH.distKm(r, o);
    return { r, km, min: LH.etaMin(km), age: Math.max(0, Date.now() - r.lts) };
  };
  const shownStatus = new Map();
  let lastOrdersHtml = '';
  function renderOrders() {
    const body = $('#ordersBody');
    let nextHtml;
    if (!orders.length) {
      nextHtml = '<div class="empty-cart"><span class="big">🧾</span><h3>No orders yet</h3><p>Orders you place on this device appear here with live tracking.</p></div>';
    } else {
      const finished = orders.some((o) => o.status === 'completed' || o.status === 'rejected');
      nextHtml = orders.map((o) => {
      const st = STATUS[o.status] || STATUS.pending;
      const flow = o.svc === 'deliver' ? FLOW_DELIVERY : FLOW;
      const step = Math.max(0, flow.indexOf(o.status));
      const label = (s) => (s === 'completed' && o.svc === 'deliver' ? 'Delivered' : STATUS[s].short);
      const tracker = o.status === 'rejected'
        ? (o.reason === CX.REASON ? '<div class="rej cx-cancelled">You cancelled this order.</div>' : `<div class="rej">Sorry, the kitchen could not take this order${o.reason ? `: ${esc(o.reason)}` : '.'}</div>`)
        : `<div class="tracker">${flow.map((s, i) => `<div class="st ${i < step || o.status === 'completed' ? 'done' : ''} ${i === step && o.status !== 'completed' ? 'now' : ''}"><i>${i < step || o.status === 'completed' ? '✓' : FLOW_ICON[s]}</i>${label(s)}</div>`).join('')}</div>`;
      const ri = riderInfo(o);
      let eta = !['completed', 'rejected', 'ready', 'out'].includes(o.status) ? `<div class="verify">Estimated ready in about ${esc(String(LH.getCfg().prep))} minutes after acceptance.</div>` : '';
      if (o.status === 'out') eta = ri ? `<div class="verify ok">🛵 About ${ri.min} min away · ${ri.km.toFixed(1)} km · updated ${ago(ri.age)}</div>` : '<div class="verify ok">🛵 On the way. Live location appears here shortly.</div>';
      const pay = o.pay === 'upi'
        ? `<div class="verify ${o.payVerified ? 'ok' : ''}">${o.payVerified ? '✔ Payment verified' : 'UPI payment awaiting verification'}</div>`
        : `<div class="verify">${o.svc === 'deliver' ? 'Cash on delivery' : 'Pay at counter'}</div>`;
      const where = o.svc === 'take' ? 'Takeaway' : o.svc === 'deliver' ? `Delivery${o.fee ? ` (incl. ${fmt(o.fee)})` : ' (free)'}` : `Dine-in${o.tbl ? ` · Table ${esc(o.tbl)}` : ''}`;
      return `<article class="order-card" data-id="${esc(o.id)}">
        <div class="head"><span class="oid">${esc(o.id)}</span><span class="badge" style="background:${st.color}">${esc(LH.statusLabel(o, o.status, o.reason))}</span></div>
        <div class="items-list">${o.it.map(([id, q]) => `${q} × ${esc(ITEMS.get(id)?.name || id)}`).join(', ')}</div>
        <strong>${fmt(o.total)}</strong> <span style="color:var(--muted);font-size:.8rem">· ${where}${o.disc ? ` · coupon ${esc(o.cp)} −${fmt(o.disc)}` : ''} · ${new Date(o.ts).toLocaleString([], { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}</span>
        ${o.svc === 'deliver' ? `<div class="verify">📍 ${esc(o.addr)}</div>` : ''}
        ${tracker}${eta}${otpBox(o)}${pay}${cancelBox(o)}
        ${o.svc === 'deliver' && !['rejected', 'completed'].includes(o.status) ? `<button class="btn ${o.status === 'out' ? 'primary' : 'ghost'}" style="margin-top:10px;width:100%" data-track="${esc(o.id)}">🗺️ Track on map</button>` : ''}
        ${o.pay === 'upi' && !o.payVerified && !['rejected', 'completed'].includes(o.status) ? `<button class="btn ghost" style="margin-top:10px;width:100%" data-pay="${esc(o.id)}">Pay by UPI</button>` : ''}
        ${o.status === 'completed' ? (o.fb ? `<div class="fb-done" aria-label="Your rating: ${o.fb.sr} out of 5">Your rating <b aria-hidden="true">${'★'.repeat(o.fb.sr)}${'☆'.repeat(5 - o.fb.sr)}</b> Thank you for your feedback!</div>` : `<button class="btn primary" style="margin-top:10px;width:100%" data-rate="${esc(o.id)}">⭐ Rate your order</button>`) : ''}
        ${['completed', 'rejected'].includes(o.status) ? `<button class="btn ghost" style="margin-top:10px;width:100%" data-again="${esc(o.id)}">🔁 Order again</button>` : ''}
        ${o.status === 'rejected' ? '' : `<button class="btn ghost" style="margin-top:10px;width:100%" data-invoice="${esc(o.id)}">🧾 Download invoice (PDF)</button>`}
      </article>`;
      }).join('') + (finished ? '<button class="btn ghost" style="width:100%" id="clearDone">Clear finished orders</button>' : '');
    }
    if (nextHtml !== lastOrdersHtml) {
      lastOrdersHtml = nextHtml;
      body.innerHTML = nextHtml;
    }
    if (!orders.length) return;
    cxSync();
    // A live status change lands with a small pop and a tap, once per change, while the drawer is open.
    const openNow = $('#ordersDrawer').classList.contains('open');
    orders.forEach((o) => {
      if (shownStatus.get(o.id) === o.status) return;
      shownStatus.set(o.id, o.status);
      if (!openNow || LHM.reduce) return;
      const ico = $(`.order-card[data-id="${CSS.escape(o.id)}"] .tracker .st.now i`, body);
      if (ico) { LHM.pop(ico, 1.35); LHM.haptic(10); }
    });
  }

  /* Invoice (no GST) for the customer's own order, downloaded as a PDF; the print dialog is the fallback. */
  // invoicepdf.js is only needed when an invoice is actually downloaded, so it is fetched on demand.
  let invoicePdfLoad = null;
  const loadInvoicePdf = () => {
    if (window.LHInvoicePdf) return Promise.resolve(window.LHInvoicePdf);
    if (invoicePdfLoad) return invoicePdfLoad;
    invoicePdfLoad = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'invoicepdf.js?v=20261101c';
      s.onload = () => (window.LHInvoicePdf ? resolve(window.LHInvoicePdf) : reject(new Error('Invoice builder missing')));
      s.onerror = () => { invoicePdfLoad = null; reject(new Error('Invoice builder could not load')); };
      document.head.appendChild(s);
    });
    return invoicePdfLoad;
  };

  async function printInvoice(o) {
    if (!o || !window.LHMail) return;
    const paid = !!o.payVerified || o.status === 'completed';
    try {
      const pdf = await loadInvoicePdf();
      await pdf.download(LH, window.LHMail, o, paid);
      toast('Invoice downloaded.');
      return;
    } catch (err) { /* fall through to print */ }
    $('#printArea').innerHTML = window.LHMail.invoiceHtml(LH, o, { paid });
    const prev = document.title;
    document.title = `Invoice ${o.id}`;
    window.print();
    document.title = prev;
  }

  /* ---------- Feedback: star ratings for the service and each product, plus an optional comment ---------- */
  const STAR_WORDS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];
  const starRow = (key, label, value) => `<div class="stars" role="radiogroup" aria-label="${esc(label)}" data-key="${esc(key)}">${[1, 2, 3, 4, 5].map((n) => `<button type="button" role="radio" aria-checked="${n === value}" aria-label="${n} star${n > 1 ? 's' : ''}" class="${n <= value ? 'on' : ''}" data-n="${n}">★</button>`).join('')}<span class="star-word">${STAR_WORDS[value] || ''}</span></div>`;
  let rate = null;

  function openRate(o) {
    if (!o || o.status !== 'completed' || o.fb) return;
    rate = { o, sr: 0, it: {}, busy: false };
    const lines = o.it.filter(([id]) => ITEMS.has(id));
    openModal(`<h2 id="modalTitle">How was your order?</h2>
      <p style="color:var(--muted)">Order <span class="oid">${esc(o.id)}</span>. Your feedback helps us serve you better.</p>
      <div class="rate-block"><h3>Our service</h3><small>Ordering, speed and staff</small>${starRow('sr', 'Service rating', 0)}</div>
      ${lines.length ? `<div class="rate-block"><h3>The food and drinks</h3><small>Rate what you had (optional)</small>
        ${lines.map(([id]) => `<div class="rate-item"><span>${ITEMS.get(id).icon} ${esc(ITEMS.get(id).name)}</span>${starRow(`it:${id}`, `Rating for ${ITEMS.get(id).name}`, 0)}</div>`).join('')}</div>` : ''}
      <div class="field"><label for="fbText">Comments (optional)</label><textarea id="fbText" rows="3" maxlength="300" placeholder="Tell us what you liked or what we can improve"></textarea></div>
      <div class="msg rate-msg" id="fbMsg" role="alert"></div>
      <div class="row-btns"><button class="btn primary" id="fbSend">Send feedback</button><button class="btn ghost" data-modal-close>Not now</button></div>`);
  }

  async function sendRate() {
    if (!rate || rate.busy) return;
    const msg = $('#fbMsg');
    if (!rate.sr) { msg.textContent = 'Please rate our service with the stars first.'; return; }
    rate.busy = true; msg.textContent = '';
    const btn = $('#fbSend');
    btn.disabled = true; btn.textContent = 'Sending...';
    const { o } = rate;
    try {
      const v = await LH.publishFeedback(o, { sr: rate.sr, ir: Object.entries(rate.it), c: $('#fbText').value });
      o.fb = { sr: v.sr, ts: Date.now() };
      saveOrders();
      rate = null;
      closeModal();
      toast('Thank you for your feedback!', 'ok');
      renderOrders();
    } catch (err) {
      rate.busy = false;
      btn.disabled = false; btn.textContent = 'Send feedback';
      msg.textContent = err && err.code === 'permission-denied' ? 'We could not save your feedback. It may already have been sent, or feedback is not open yet.' : 'Could not send your feedback. Please check your connection and try again.';
    }
  }

  $('#modalCard').addEventListener('click', (e) => {
    if (!rate) return;
    const star = e.target.closest('.stars button');
    if (star) {
      const grp = star.closest('.stars');
      const key = grp.dataset.key;
      let n = Number(star.dataset.n);
      if (key === 'sr') rate.sr = n;
      else { const id = key.slice(3); if (rate.it[id] === n) { delete rate.it[id]; n = 0; } else rate.it[id] = n; }
      $$('button', grp).forEach((b) => { const on = Number(b.dataset.n) <= n; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(Number(b.dataset.n) === n)); });
      $('.star-word', grp).textContent = STAR_WORDS[n] || '';
      $('#fbMsg').textContent = '';
    } else if (e.target.closest('#fbSend')) sendRate();
  });
  // Arrow keys move within a star-rating group (the radiogroup keyboard pattern).
  $('#modalCard').addEventListener('keydown', (e) => {
    const star = e.target.closest('.stars button');
    if (!star || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const btns = $$('button', star.closest('.stars'));
    const i = btns.indexOf(star);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? i - 1 : i + 1;
    const target = btns[Math.max(0, Math.min(btns.length - 1, next))];
    target.focus();
    target.click();
  });

  $('#ordersBody').addEventListener('click', (e) => {
    const rt = e.target.closest('[data-rate]');
    if (rt) { openRate(orders.find((x) => x.id === rt.dataset.rate)); return; }
    const inv = e.target.closest('[data-invoice]');
    if (inv) { printInvoice(orders.find((x) => x.id === inv.dataset.invoice)); return; }
    const again = e.target.closest('[data-again]');
    if (again) { reorder(again.dataset.again); return; }
    const tr = e.target.closest('[data-track]');
    if (tr) { openTrack(tr.dataset.track); return; }
    const pay = e.target.closest('[data-pay]');
    if (pay) { const o = orders.find((x) => x.id === pay.dataset.pay); if (o) { closeDrawers(true); showSuccess(o); } return; }
    if (e.target.closest('#clearDone')) {
      orders = orders.filter((o) => o.status !== 'completed' && o.status !== 'rejected');
      saveOrders(); renderOrders();
    }
  });

  function reorder(id) {
    const o = orders.find((x) => x.id === id);
    if (!o) return;
    let added = 0; let skipped = 0;
    o.it.forEach(([item, q]) => {
      if (!orderable(item) || isOut(item)) { skipped++; return; }
      cart[item] = Math.min(25, (cart[item] || 0) + q);
      added++;
    });
    if (!added) { toast('Those items are not available right now.', 'bad'); return; }
    saveCart();
    if (['dine', 'take', 'deliver'].includes(o.svc)) { service = o.svc; store.set('svc', service); }
    $$('.card').forEach((c) => updateCard(c.dataset.id));
    openDrawer('cartDrawer');
    toast(skipped ? `Added to your cart. ${skipped} item${skipped === 1 ? ' is' : 's are'} unavailable right now.` : 'Added to your cart.', skipped ? '' : 'ok');
  }

  /* ---------- Live delivery tracking (OpenStreetMap) ---------- */
  let trackId = null, trackCtl = null, trackToken = 0, trackTimer = 0, userMoved = false, trackFocus = null;
  const trackOrder = () => orders.find((x) => x.id === trackId);

  function drawRider() {
    const o = trackOrder();
    if (!trackCtl || !o) return;
    const r = riders.get(o.id);
    if (r && o.status === 'out') trackCtl.setRider(r.lat, r.lng); else trackCtl.clearRider();
    if (!userMoved) trackCtl.fit();
  }

  function renderTrack() {
    const o = trackOrder();
    if (!o || $('#trackView').hidden) return;
    const ri = riderInfo(o);
    let sub, info;
    if (o.status === 'completed') { sub = 'Delivered ✅'; info = '<b>Your order has been delivered.</b> Enjoy your meal!'; }
    else if (o.status === 'rejected') { sub = 'Cancelled'; info = o.reason === CX.REASON ? '<b>You cancelled this order.</b>' : `<b>This order was not accepted.</b>${o.reason ? ` ${esc(o.reason)}` : ''}`; }
    else if (o.status === 'out' && ri) {
      sub = `About ${ri.min} min away`;
      info = `<b>🛵 ${ri.km.toFixed(1)} km from you</b> · updated ${ago(ri.age)}${ri.age > 180000 ? '<br><span class="tv-warn">Live location is delayed. The delivery partner may be in a low-signal area.</span>' : ''}`;
    } else if (o.status === 'out') { sub = 'On the way'; info = '<b>🛵 Your order is out for delivery.</b> Live location appears here as soon as it is shared.'; }
    else { sub = LH.statusLabel(o, o.status); info = "<b>We're preparing your order.</b> You'll see your delivery partner here once it is out for delivery."; }
    $('#tvSub').textContent = sub;
    $('#tvInfo').innerHTML = `<div>${info}</div>${otpBox(o)}<div class="tv-addr">📍 ${esc(o.addr)}</div>`;
  }

  async function openTrack(id) {
    const o = orders.find((x) => x.id === id);
    if (!o || o.svc !== 'deliver') return;
    closeDrawers(true);
    trackId = id; userMoved = false;
    trackFocus = document.activeElement;
    const tv = $('#trackView');
    delete tv.dataset.ogHiding;
    tv.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    tv.hidden = false;
    document.body.style.overflow = 'hidden';
    $('#tvTitle').textContent = `Order ${o.id}`;
    renderTrack();
    $('#tvClose').focus();
    clearInterval(trackTimer);
    trackTimer = setInterval(renderTrack, 15000);
    const token = ++trackToken;
    try {
      const ctl = await window.LHMap.create($('#tvMap'), { pan: true });
      if (token !== trackToken) { ctl.destroy(); return; }
      trackCtl = ctl;
      ctl.map.on('dragstart', () => { userMoved = true; });
      ctl.setDest(o.lat, o.lng);
      ctl.fit();
      drawRider();
    } catch (e) {
      $('#tvMap').innerHTML = '<p class="tv-fail">The map could not load. Your order status is still updating live.</p>';
    }
  }

  function closeTrack() {
    const tv = $('#trackView');
    if (tv.hidden || tv.dataset.ogHiding) return;
    trackToken++;
    clearInterval(trackTimer);
    if (trackCtl) { try { trackCtl.destroy(); } catch (e) { /* already gone */ } trackCtl = null; }
    $('#tvMap').innerHTML = '';
    trackId = null;
    LHM.hide(tv, () => { tv.hidden = true; document.body.style.overflow = ''; if (trackFocus && trackFocus.focus) trackFocus.focus(); }, { frames: [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.985)' }], ms: 220 });
  }
  $('#tvClose').addEventListener('click', closeTrack);
  $('#tvFit').addEventListener('click', () => { userMoved = false; if (trackCtl) trackCtl.fit(); });

  /* ---------- Event bookings (parties, celebrations, meetups) ---------- */
  const EV = LH.EVENT;
  const EVS = LH.EVENT_STATUS;
  const cafePhone = () => (window.LHMail && window.LHMail.CAFE && window.LHMail.CAFE.phone) || '';
  let events = store.get('events', []).map((e) => {
    const v = LH.validateEvent(e);
    return v ? { ...v, status: EVS[e.status] ? e.status : 'pending', statusTs: Number(e.statusTs) || 0, reason: LH.clean(e.reason, 80), moved: LH.validMove(e.moved) } : null;
  }).filter(Boolean);
  const saveEvents = () => {
    store.set('events', events.slice(0, 25));
    LH.watchEv(events.filter((e) => ['pending', 'confirmed'].includes(e.status)).map((e) => e.id));
  };
  saveEvents();
  let lastEvent = 0;
  let evView = 'book';
  const addDays = (n) => LH.dateKey(new Date(Date.now() + n * 86400000));
  const evForm = { ty: 'bday', d: addDays(1), st: 18 * 60, h: 3, g: 10, dec: false, nt: '', n: undefined, p: '' };
  const evOn = () => LH.getEvCfg().on;
  const evDay = (s) => LH.parseDateKey(s).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const evWhen = (e) => `${evDay(e.d)} · ${LH.eventRange(e.st, e.h)}`;
  const hrs = (h) => `${h} hour${h === 1 ? '' : 's'}`;
  const maxHours = (st) => Math.min(EV.MAX_H, Math.floor((EV.CLOSE - st) / 60));

  const quoteRows = (h, dec) => {
    const q = LH.eventQuote(h, dec);
    return `<dl class="ev-quote"><div><dt>Venue · ${hrs(q.hours)} × ${fmt(EV.RATE)}</dt><dd>${fmt(q.rent)}</dd></div>
      <div><dt>Post-event cleaning</dt><dd>${fmt(q.clean)}</dd></div>
      ${q.decor ? `<div><dt>Basic decoration</dt><dd>${fmt(q.decor)}</dd></div>` : ''}
      <div class="tot"><dt>Total</dt><dd>${fmt(q.total)}</dd></div></dl>`;
  };

  function evFormHTML() {
    const f = evForm;
    if (f.n === undefined) { const prof = store.get('profile', {}); f.n = prof.n || ''; f.p = prof.p || ''; }
    if (!LH.inEventWindow(f.d)) f.d = addDays(1);
    const types = LH.EVENT_TYPES.map((t) => `<option value="${t.id}"${f.ty === t.id ? ' selected' : ''}>${t.icon} ${esc(t.label)}</option>`).join('');
    const starts = [];
    for (let m = EV.OPEN; m <= EV.LAST_START; m += EV.STEP) starts.push(`<option value="${m}"${m === f.st ? ' selected' : ''}>${LH.clock(m)}</option>`);
    return `<form class="form ev-form" id="evForm" novalidate>
      <div class="pay-note">🎉 <b>${fmt(EV.RATE)}</b> per hour · <b>${fmt(EV.CLEAN)}</b> post-event cleaning · optional basic decoration <b>${fmt(EV.DECOR)}</b>. You pay at the cafe on the day.</div>
      <div class="field"><label for="evType">Type of event</label><select id="evType">${types}</select></div>
      <div class="field" id="fEvDate"><label for="evDate">Date</label><input id="evDate" type="date" min="${addDays(0)}" max="${addDays(EV.DAYS)}" value="${esc(f.d)}"><div class="msg"></div></div>
      <div class="ev-two">
        <div class="field"><label for="evStart">Start time</label><select id="evStart">${starts.join('')}</select></div>
        <div class="field"><label for="evHours">Duration</label><select id="evHours"></select></div>
      </div>
      <div class="ev-avail" id="evAvail" role="status" aria-live="polite"></div>
      <div class="field" id="fEvGuests"><label for="evGuests">Number of guests</label><input id="evGuests" type="number" inputmode="numeric" min="1" max="${EV.MAX_GUESTS}" value="${esc(f.g)}"><div class="msg"></div></div>
      <div class="field" id="fEvName"><label for="evName">Your name</label><input id="evName" maxlength="40" autocomplete="name" value="${esc(f.n)}" placeholder="e.g. Anita"><div class="msg"></div></div>
      <div class="field" id="fEvPhone"><label for="evPhone">Mobile number</label><input id="evPhone" inputmode="tel" maxlength="14" autocomplete="tel" value="${esc(f.p)}" placeholder="10-digit number"><div class="msg"></div></div>
      <label class="ev-check"><input type="checkbox" id="evDecor"${f.dec ? ' checked' : ''}><span>🎈 Basic decoration <b>+${fmt(EV.DECOR)}</b></span></label>
      <div class="field"><label for="evNote">Special requests (optional)</label><textarea id="evNote" rows="2" maxlength="200" placeholder="Cake, theme, seating, music...">${esc(f.nt)}</textarea></div>
      <div id="evQuote"></div>
    </form>`;
  }

  function fillHours() {
    const sel = $('#evHours');
    if (!sel) return;
    const max = maxHours(evForm.st);
    if (evForm.h > max) evForm.h = max;
    sel.innerHTML = Array.from({ length: max - EV.MIN_H + 1 }, (_, i) => EV.MIN_H + i).map((h) => `<option value="${h}"${h === evForm.h ? ' selected' : ''}>${hrs(h)}</option>`).join('');
  }

  const slotText = ([a, b]) => `${LH.clock(a)} - ${LH.clock(b)}`;
  function evClash() {
    return LH.inEventWindow(evForm.d) ? LH.slotsClash(evForm.st, evForm.h, LH.getEvCfg().busy[evForm.d]) : null;
  }

  function updateEvForm() {
    if (!$('#evForm')) return;
    const f = evForm;
    const av = $('#evAvail');
    if (!LH.inEventWindow(f.d)) av.innerHTML = '';
    else {
      const busy = LH.getEvCfg().busy[f.d] || [];
      const clash = LH.slotsClash(f.st, f.h, busy);
      av.innerHTML = clash
        ? `<div class="ev-bad">⛔ That time overlaps an existing booking (${esc(slotText(clash))}). Please pick another time.</div>`
        : busy.length
          ? `<div class="ev-ok">✅ Your slot is free. Already booked that day: ${busy.map((s) => esc(slotText(s))).join(', ')}.</div>`
          : '<div class="ev-ok">✅ That day is open. We confirm every booking personally.</div>';
    }
    $('#evQuote').innerHTML = quoteRows(f.h, f.dec);
    const total = $('#evTotal');
    if (total) total.textContent = fmt(LH.eventQuote(f.h, f.dec).total);
    const send = $('#evSend');
    if (send && !send.dataset.busy) send.disabled = !!evClash();
  }

  const evDone = (e) => ['declined', 'cancelled', 'completed'].includes(e.status);
  function evListHTML() {
    if (!events.length) return '<div class="empty-cart"><span class="big">🎉</span><h3>No bookings yet</h3><p>Event bookings you make on this device appear here.</p></div>';
    const tel = cafePhone();
    return events.map((e) => {
      const st = EVS[e.status] || EVS.pending;
      const t = LH.EVENT_TYPE.get(e.ty);
      const foot = e.status === 'pending' ? 'Awaiting our confirmation. You pay at the cafe on the day.'
        : e.status === 'confirmed' ? `✅ Your slot is reserved. Please pay ${fmt(e.total)} at the cafe on the day.`
          : e.status === 'completed' ? 'Thank you for celebrating with us!' : '';
      return `<article class="order-card ev-card" data-ev="${esc(e.id)}">
        <div class="head"><span class="oid">${esc(e.id)}</span><span class="badge" style="background:${st.color}">${esc(st.label)}</span></div>
        <h3>${t.icon} ${esc(t.label)}</h3>
        <p class="ev-when">📅 ${esc(evWhen(e))}</p>
        ${e.moved && e.moved.od ? `<p class="ev-meta">🔁 Rescheduled from ${esc(evDay(e.moved.od))} · ${esc(LH.eventRange(e.moved.os, e.moved.oh))}</p>` : ''}
        <p class="ev-meta">${e.g} guest${e.g === 1 ? '' : 's'} · ${esc(e.n)}${e.nt ? ` · “${esc(e.nt)}”` : ''}</p>
        ${quoteRows(e.h, e.dec)}
        ${e.status === 'declined' || e.status === 'cancelled' ? `<div class="rej">${e.status === 'declined' ? 'Sorry, we could not take this booking' : 'This booking was cancelled'}${e.reason ? `: ${esc(e.reason)}` : '.'}</div>` : ''}
        ${foot ? `<div class="verify ${e.status === 'confirmed' ? 'ok' : ''}">${foot}</div>` : ''}
        ${!evDone(e) && tel ? `<div class="verify">To change or cancel, call <a href="tel:${esc(tel)}">${esc(tel)}</a>.</div>` : ''}
      </article>`;
    }).join('') + (events.some(evDone) ? '<button class="btn ghost" style="width:100%" id="evClear">Clear finished bookings</button>' : '');
  }

  function renderEvents() {
    const body = $('#eventsBody');
    const foot = $('#eventsFoot');
    const seg = `<div class="seg" role="group" aria-label="Event bookings"><button type="button" data-evv="book" class="${evView === 'book' ? 'on' : ''}">Book an event</button><button type="button" data-evv="mine" class="${evView === 'mine' ? 'on' : ''}">My bookings${events.length ? ` (${events.length})` : ''}</button></div>`;
    if (evView === 'book' && evOn()) {
      body.innerHTML = `${seg}<div style="margin-top:1rem">${evFormHTML()}</div>`;
      foot.hidden = false;
      foot.innerHTML = `<div class="sum"><span>Total</span><strong id="evTotal"></strong></div><button class="btn primary" style="width:100%" id="evSend" type="button">Request booking</button>`;
      fillHours();
      updateEvForm();
      return;
    }
    foot.hidden = true;
    const tel = cafePhone();
    const closed = evView === 'book' ? `<div class="empty-cart"><span class="big">🎉</span><h3>Bookings are closed</h3><p>We are not taking event bookings online right now.${tel ? ` Please call us on ${esc(tel)}.` : ''}</p></div>` : evListHTML();
    body.innerHTML = `${seg}<div style="margin-top:1rem">${closed}</div>`;
  }

  const nowMinutes = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };

  async function sendEvent() {
    if (!evOn()) { toast('Event bookings are closed right now.', 'bad'); return; }
    const f = evForm;
    const name = LH.clean(f.n, 40);
    const phone = String(f.p || '').replace(/[^\d+]/g, '');
    const digits = phone.replace(/\D/g, '');
    const g = Math.floor(Number(f.g));
    const dateOk = LH.inEventWindow(f.d);
    const gOk = g >= 1 && g <= EV.MAX_GUESTS;
    const phOk = digits.length >= 10 && digits.length <= 13;
    setErr('fEvDate', dateOk ? '' : `Choose a date within the next ${EV.DAYS} days`);
    setErr('fEvGuests', gOk ? '' : `Enter between 1 and ${EV.MAX_GUESTS} guests`);
    setErr('fEvName', name ? '' : 'Please enter your name');
    setErr('fEvPhone', phOk ? '' : 'Enter a valid mobile number');
    if (!dateOk || !gOk || !name || !phOk) { const bad = $('#evForm .field.err input'); if (bad) bad.focus(); return; }
    if (evClash()) { toast('That time is already booked. Please pick another time.', 'bad'); return; }
    if (f.d === addDays(0) && f.st <= nowMinutes()) { toast('That start time has already passed today.', 'bad'); return; }
    if (Date.now() - lastEvent < 15000) { toast('Please wait a few seconds before sending another booking.', 'bad'); return; }
    const btn = $('#evSend');
    btn.disabled = true;
    btn.dataset.busy = '1';
    btn.textContent = 'Sending securely...';
    try {
      const ev = await LH.publishEvent({ ty: f.ty, d: f.d, st: f.st, h: f.h, g, dec: f.dec, nt: f.nt, n: name, p: phone });
      lastEvent = Date.now();
      store.set('profile', { ...store.get('profile', {}), n: name, p: phone });
      events.unshift({ ...ev, status: 'pending', statusTs: 0, reason: '' });
      saveEvents();
      f.nt = '';
      evView = 'mine';
      closeDrawers(true);
      showEventSuccess(events[0]);
      confetti();
    } catch (err) {
      toast(err && err.code === 'permission-denied' ? 'Event bookings are not available right now. Please call us.' : 'Could not send the booking. Please try again.', 'bad');
      delete btn.dataset.busy;
      btn.textContent = 'Request booking';
      btn.disabled = false;
      updateEvForm();
    }
  }

  function showEventSuccess(e) {
    const t = LH.EVENT_TYPE.get(e.ty);
    openModal(`<h2 id="modalTitle">Booking requested 🎉</h2>
      <p style="color:var(--muted)">Your booking ID is <span class="oid">${esc(e.id)}</span>. It is not final until we confirm it. The status updates live in My bookings.</p>
      <div class="pay-note"><b>${t.icon} ${esc(t.label)}</b><br>${esc(evWhen(e))} · ${e.g} guest${e.g === 1 ? '' : 's'}<br>Total <b>${fmt(e.total)}</b>, payable at the cafe on the day.</div>
      ${pushBox(e.id)}
      <div class="row-btns"><button class="btn ghost" id="evMine">View my bookings</button><button class="btn ghost" data-modal-close>Close</button></div>`);
    pushWire(e.id);
    $('#evMine').addEventListener('click', () => { closeModal(); openDrawer('eventsDrawer'); });
  }

  function onEvInput(ev) {
    const t = ev.target;
    if (evView !== 'book') return;
    switch (t.id) {
      case 'evType': evForm.ty = t.value; break;
      case 'evDate': evForm.d = t.value; break;
      case 'evStart': evForm.st = Number(t.value); fillHours(); break;
      case 'evHours': evForm.h = Number(t.value); break;
      case 'evGuests': evForm.g = t.value; break;
      case 'evName': evForm.n = t.value; break;
      case 'evPhone': evForm.p = t.value; break;
      case 'evDecor': evForm.dec = t.checked; break;
      case 'evNote': evForm.nt = t.value; break;
      default: return;
    }
    $$('#evForm .field').forEach((f) => { f.classList.remove('err'); const m = $('.msg', f); if (m) m.textContent = ''; });
    updateEvForm();
  }
  $('#eventsBody').addEventListener('input', onEvInput);
  $('#eventsBody').addEventListener('change', onEvInput);
  $('#eventsBody').addEventListener('click', (e) => {
    const v = e.target.closest('[data-evv]');
    if (v) { evView = v.dataset.evv; renderEvents(); return; }
    if (e.target.closest('#evClear')) { events = events.filter((x) => !evDone(x)); saveEvents(); renderEvents(); }
  });
  $('#eventsFoot').addEventListener('click', (e) => { if (e.target.closest('#evSend')) sendEvent(); });
  const openEvents = () => { if (!evOn()) evView = 'mine'; openDrawer('eventsDrawer'); };
  $('#eventsBtn').addEventListener('click', openEvents);
  $('#heroEvents').addEventListener('click', () => { evView = 'book'; openDrawer('eventsDrawer'); });

  let evWas = null;
  function applyEvCfg() {
    const on = evOn();
    $('#eventsBtn').hidden = !(on || events.length);
    $('#heroEvents').hidden = !on;
    $('#evHeroNote').hidden = !on;
    const open = $('#eventsDrawer').classList.contains('open');
    if (open && evView === 'book') { if (evWas !== null && evWas !== on) renderEvents(); else updateEvForm(); }
    evWas = on;
  }
  LH.on('evcfg', applyEvCfg);
  // The owner cleared all storefront data: forget saved orders and bookings placed before that moment.
  LH.on('wipe', ({ ts }) => {
    if (ts <= Number(store.get('wipeTs', 0))) return;
    store.set('wipeTs', ts);
    orders = orders.filter((o) => o.ts > ts);
    events = events.filter((e) => e.ts > ts);
    parkTok = parkTok.filter((t) => t.ts > ts);
    kidsTok = kidsTok.filter((t) => t.ts > ts);
    saveOrders(); saveEvents(); saveParkTok(); saveKidsTok();
    if ($('#ordersDrawer').classList.contains('open')) renderOrders();
    if ($('#eventsDrawer').classList.contains('open')) renderEvents();
    if ($('#perksDrawer').classList.contains('open')) renderPerks();
  });
  LH.on('evstatus', ({ id, s, r, ts, mv }) => {
    const e = events.find((x) => x.id === id);
    if (!e || ts < e.statusTs) return;
    const changed = e.status !== s;
    const moved = !!mv && (e.d !== mv.d || e.st !== mv.st || e.h !== mv.h);
    e.status = s; e.statusTs = ts; e.reason = r || '';
    if (mv) Object.assign(e, LH.moveEvent(e, mv), { moved: mv.od ? mv : e.moved });
    saveEvents();
    if (moved) {
      toast(`Booking ${id} moved to ${evWhen(e)}`, 'ok');
      if (!$('#eventsDrawer').classList.contains('open')) $('#eventsDot').hidden = false;
    } else if (changed) {
      toast(`Booking ${id}: ${EVS[s].label}`, s === 'declined' || s === 'cancelled' ? 'bad' : 'ok');
      if (!$('#eventsDrawer').classList.contains('open')) $('#eventsDot').hidden = false;
    }
    if ($('#eventsDrawer').classList.contains('open') && evView === 'mine') renderEvents();
  });

  /* ---------- Free perks: parking tokens and kids play-area tokens ----------
     Free parking is advertised at the cafe; a token is the proof shown at the parking area. The kids play area is free
     too: the parent sends a request, the cafe approves it, and the staff start and end the play session so the parent
     can see how long their children played. Both are switched on from the admin console. */
  const PKS = LH.PARK_STATUS, KDS = LH.KIDS_STATUS;
  const loadTokens = (key, valid, states, dflt) => (Array.isArray(store.get(key, [])) ? store.get(key, []) : [])
    .map((t) => {
      const v = valid(t);
      return v ? { ...v, status: states[t.status] ? t.status : dflt, statusTs: Number(t.statusTs) || 0, ps: Number(t.ps) || 0, pe: Number(t.pe) || 0, reason: LH.clean(t.reason, 80) } : null;
    }).filter(Boolean).slice(0, 25);
  let parkTok = loadTokens('parking', LH.validateParking, PKS, 'active');
  let kidsTok = loadTokens('kids', LH.validateKids, KDS, 'pending');
  const saveParkTok = () => { store.set('parking', parkTok.slice(0, 25)); LH.watchPk(parkTok.filter((t) => t.status === 'active').map((t) => t.id)); };
  const saveKidsTok = () => { store.set('kids', kidsTok.slice(0, 25)); LH.watchKd(kidsTok.filter((t) => ['pending', 'approved', 'playing'].includes(t.status)).map((t) => t.id)); };
  saveParkTok(); saveKidsTok();
  const perksOn = () => LH.getPerksCfg();
  const nowClock = (ts) => new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  let lastTok = 0;
  let pkView = 'park';
  const tkForm = { n: undefined, p: '', veh: '', g: 1, nt: '' };
  // Attention for the perks entry: the ticket button pings until the drawer is first opened on this device.
  let pkSeen = store.get('pkSeen', false) === true;
  let pkNudged = store.get('pkNudged', false) === true;
  let pkNudge = null;

  function tkSeg() {
    const mine = parkTok.length + kidsTok.length;
    return `<div class="seg" role="group" aria-label="Free perks"><button type="button" data-tkv="park" class="${pkView === 'park' ? 'on' : ''}">🅿️ Parking</button><button type="button" data-tkv="kids" class="${pkView === 'kids' ? 'on' : ''}">🧸 Kids play</button><button type="button" data-tkv="mine" class="${pkView === 'mine' ? 'on' : ''}">My tokens${mine ? ` (${mine})` : ''}</button></div>`;
  }

  function pkFormHTML() {
    if (tkForm.n === undefined) { const prof = store.get('profile', {}); tkForm.n = prof.n || ''; tkForm.p = prof.p || ''; }
    return `<form class="form" id="pkForm" novalidate>
      <div class="pay-note">🅿️ <b>Free parking</b> for OG Box guests. Show this token at the parking area.</div>
      <div class="field" id="fPkName"><label for="pkName">Your name</label><input id="pkName" maxlength="40" autocomplete="name" value="${esc(tkForm.n)}" placeholder="e.g. Anita"><div class="msg"></div></div>
      <div class="field" id="fPkPhone"><label for="pkPhone">Mobile number</label><input id="pkPhone" inputmode="tel" maxlength="14" autocomplete="tel" value="${esc(tkForm.p)}" placeholder="10-digit number"><div class="msg"></div></div>
      <div class="field"><label for="pkVeh">Vehicle number (optional)</label><input id="pkVeh" maxlength="16" value="${esc(tkForm.veh)}" placeholder="e.g. TN 09 AB 1234"></div>
    </form>`;
  }

  function kdFormHTML() {
    if (tkForm.n === undefined) { const prof = store.get('profile', {}); tkForm.n = prof.n || ''; tkForm.p = prof.p || ''; }
    return `<form class="form" id="kdForm" novalidate>
      <div class="pay-note">🧸 <b>Free kids' play area.</b> Send a request and we approve it; your token then shows how long your children played.</div>
      <div class="field" id="fKdName"><label for="kdName">Parent's name</label><input id="kdName" maxlength="40" autocomplete="name" value="${esc(tkForm.n)}" placeholder="e.g. Anita"><div class="msg"></div></div>
      <div class="field" id="fKdPhone"><label for="kdPhone">Mobile number</label><input id="kdPhone" inputmode="tel" maxlength="14" autocomplete="tel" value="${esc(tkForm.p)}" placeholder="10-digit number"><div class="msg"></div></div>
      <div class="field"><label for="kdCount">How many children?</label><input id="kdCount" type="number" inputmode="numeric" min="1" max="${LH.KIDS_MAX}" value="${esc(tkForm.g)}"></div>
      <div class="field"><label for="kdNote">Child's name or note (optional)</label><input id="kdNote" maxlength="80" value="${esc(tkForm.nt)}" placeholder="e.g. Arjun, 5 years"></div>
    </form>`;
  }

  function tokCard(t, kind) {
    const st = (kind === 'park' ? PKS : KDS)[t.status] || (kind === 'park' ? PKS.active : KDS.pending);
    const when = new Date(t.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const title = kind === 'park'
      ? `🅿️ <b>Free parking token</b>${t.veh ? ` · ${esc(t.veh)}` : ''}`
      : `🧸 <b>Free kids' play area</b> · ${t.g} child${t.g === 1 ? '' : 'ren'}${t.nt ? ` · ${esc(t.nt)}` : ''}`;
    const foot = kind === 'park'
      ? (t.status === 'out' && t.statusTs > t.ts ? `Parked for <b>${LH.durStr(t.statusTs - t.ts)}</b>.` : 'Show this token at the parking area. It is free for OG Box guests.')
      : t.status === 'playing' && t.ps ? `Playing since ${esc(nowClock(t.ps))} · <b>${LH.durStr(LH.playMs(t))}</b> so far.`
        : t.status === 'done' && t.ps ? `Total time in the play area: <b>${LH.durStr(LH.playMs(t))}</b>.`
          : t.status === 'approved' ? 'Show this token at the play-area entrance.'
            : t.status === 'pending' ? 'Waiting for the cafe to approve your request.' : '';
    return `<article class="order-card" data-tk="${esc(t.id)}">
      <div class="head"><span class="oid">${esc(t.id)}</span><span class="badge" style="background:${st.color}">${esc(st.label)}</span></div>
      <p class="ev-meta">${title}</p>
      <p class="ev-meta">Issued ${esc(when)}</p>
      ${t.status === 'declined' || t.status === 'cancelled' ? `<div class="rej">${esc(t.reason || 'The cafe could not take this request.')}</div>` : ''}
      ${foot ? `<div class="verify ${t.status === 'approved' || t.status === 'playing' ? 'ok' : ''}">${foot}</div>` : ''}
    </article>`;
  }

  function renderPerks() {
    const body = $('#perksBody');
    const foot = $('#perksFoot');
    if (!body) return;
    foot.hidden = true;
    const seg = tkSeg();
    const on = perksOn();
    if (pkView === 'park' && on.park) {
      body.innerHTML = `${seg}<div style="margin-top:1rem">${pkFormHTML()}</div><button class="btn primary" style="width:100%;margin-top:.75rem" id="pkSend" type="button">Get free parking token</button>`;
      return;
    }
    if (pkView === 'kids' && on.kids) {
      body.innerHTML = `${seg}<div style="margin-top:1rem">${kdFormHTML()}</div><button class="btn primary" style="width:100%;margin-top:.75rem" id="kdSend" type="button">Request play-area token</button>`;
      return;
    }
    if (pkView === 'mine') {
      const all = [...parkTok.map((t) => ({ t, kind: 'park' })), ...kidsTok.map((t) => ({ t, kind: 'kids' }))].sort((a, b) => b.t.ts - a.t.ts);
      body.innerHTML = `${seg}<div style="margin-top:1rem">${all.length ? all.map(({ t, kind }) => tokCard(t, kind)).join('') : `<div class="empty-cart"><span class="big">🎟</span><h3>No tokens yet</h3><p>Parking tokens and play-area tokens you get on this device appear here.</p></div>`}</div>`;
      return;
    }
    const tel = cafePhone();
    body.innerHTML = `${seg}<div style="margin-top:1rem"><div class="empty-cart"><span class="big">🎟</span><h3>${pkView === 'park' ? 'Parking tokens are off' : 'Play-area tokens are off'}</h3><p>This free perk is not available right now.${tel ? ` Please ask our staff or call ${esc(tel)}.` : ''}</p></div></div>`;
  }

  function showTokenSuccess(t, kind) {
    const note = kind === 'park'
      ? '<b>Free parking</b> for your visit. Show this token at the parking area.'
      : 'We will approve it in a moment. The timer starts when our staff begins the play session, and this page follows it live.';
    openModal(`<h2 id="modalTitle">${kind === 'park' ? 'Parking token ready 🅿️' : 'Play-area token requested 🧸'}</h2>
      <p style="color:var(--muted)">${note}</p>
      <div class="pay-note" style="text-align:center"><b style="font-size:1.6rem;letter-spacing:.12em">${esc(t.id)}</b><br>${kind === 'park' ? (t.veh ? `${esc(t.veh)} · ` : '') : `${t.g} child${t.g === 1 ? '' : 'ren'} · `}${esc(t.n)}</div>
      <div class="row-btns"><button class="btn ghost" id="tkMine">View my tokens</button><button class="btn ghost" data-modal-close>Close</button></div>`);
    $('#tkMine').addEventListener('click', () => { closeModal(); openDrawer('perksDrawer'); });
  }

  async function sendParking() {
    if (!perksOn().park) { toast('Parking tokens are off right now.', 'bad'); return; }
    const name = LH.clean(tkForm.n, 40);
    const digits = String(tkForm.p || '').replace(/\D/g, '');
    setErr('fPkName', name ? '' : 'Please enter your name');
    setErr('fPkPhone', digits.length >= 10 ? '' : 'Enter a valid mobile number');
    if (!name || digits.length < 10) { const bad = $('#pkForm .field.err input'); if (bad) bad.focus(); return; }
    if (Date.now() - lastTok < 10000) { toast('Please wait a few seconds before getting another token.', 'bad'); return; }
    const btn = $('#pkSend');
    btn.disabled = true;
    btn.textContent = 'Creating your token...';
    try {
      const t = await LH.publishParking({ n: name, p: tkForm.p, veh: tkForm.veh });
      lastTok = Date.now();
      store.set('profile', { ...store.get('profile', {}), n: name, p: tkForm.p });
      parkTok.unshift({ ...t, status: 'active', statusTs: 0, ps: 0, pe: 0, reason: '' });
      saveParkTok();
      pkView = 'mine';
      closeDrawers(true);
      showTokenSuccess(t, 'park');
      confetti();
    } catch (err) {
      toast(err && err.code === 'permission-denied' ? 'Parking tokens are not available right now. Please ask our staff.' : 'Could not create the token. Please try again.', 'bad');
      btn.disabled = false;
      btn.textContent = 'Get free parking token';
    }
  }

  async function sendKids() {
    if (!perksOn().kids) { toast('Play-area tokens are off right now.', 'bad'); return; }
    const name = LH.clean(tkForm.n, 40);
    const digits = String(tkForm.p || '').replace(/\D/g, '');
    const g = Math.floor(Number(tkForm.g));
    const gOk = g >= 1 && g <= LH.KIDS_MAX;
    setErr('fKdName', name ? '' : 'Please enter your name');
    setErr('fKdPhone', digits.length >= 10 ? '' : 'Enter a valid mobile number');
    if (!name || digits.length < 10 || !gOk) {
      if (!gOk) toast(`Enter between 1 and ${LH.KIDS_MAX} children.`, 'bad');
      const bad = $('#kdForm .field.err input'); if (bad) bad.focus();
      return;
    }
    if (Date.now() - lastTok < 10000) { toast('Please wait a few seconds before sending another request.', 'bad'); return; }
    const btn = $('#kdSend');
    btn.disabled = true;
    btn.textContent = 'Sending request...';
    try {
      const t = await LH.publishKids({ n: name, p: tkForm.p, g, nt: tkForm.nt });
      lastTok = Date.now();
      store.set('profile', { ...store.get('profile', {}), n: name, p: tkForm.p });
      kidsTok.unshift({ ...t, status: 'pending', statusTs: 0, ps: 0, pe: 0, reason: '' });
      saveKidsTok();
      pkView = 'mine';
      closeDrawers(true);
      showTokenSuccess(t, 'kids');
      confetti();
    } catch (err) {
      toast(err && err.code === 'permission-denied' ? 'Play-area tokens are not available right now. Please ask our staff.' : 'Could not send the request. Please try again.', 'bad');
      btn.disabled = false;
      btn.textContent = 'Request play-area token';
    }
  }

  function onTkInput(ev) {
    const t = ev.target;
    switch (t.id) {
      case 'pkName': case 'kdName': tkForm.n = t.value; break;
      case 'pkPhone': case 'kdPhone': tkForm.p = t.value; break;
      case 'pkVeh': tkForm.veh = t.value; break;
      case 'kdCount': tkForm.g = t.value; break;
      case 'kdNote': tkForm.nt = t.value; break;
      default: return;
    }
    $$('#perksBody .field').forEach((f) => { f.classList.remove('err'); const m = $('.msg', f); if (m) m.textContent = ''; });
  }
  $('#perksBody').addEventListener('input', onTkInput);
  $('#perksBody').addEventListener('change', onTkInput);
  $('#perksBody').addEventListener('click', (e) => {
    const v = e.target.closest('[data-tkv]');
    if (v) { pkView = v.dataset.tkv; renderPerks(); return; }
    if (e.target.closest('#pkSend')) sendParking();
    if (e.target.closest('#kdSend')) sendKids();
  });
  // The ticket button pings gently until Perks & tokens has been opened once (never with reduced motion).
  function perkAttention() {
    const btn = $('#perksBtn');
    if (!btn) return;
    btn.classList.toggle('perk-attn', !LHM.reduce && !pkSeen && (perksOn().park || perksOn().kids));
  }
  // A cart-style pop when a token changes status, so parents notice without the drawer open.
  function perkBump() {
    const btn = $('#perksBtn');
    if (!btn || LHM.reduce) return;
    btn.classList.remove('bump');
    void btn.offsetWidth;
    btn.classList.add('bump');
    setTimeout(() => btn.classList.remove('bump'), 520);
  }
  function hidePerkNudge() {
    if (!pkNudge) return;
    const el = pkNudge;
    pkNudge = null;
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  }
  // A one-time callout under the ticket button for first-time visitors, while at least one perk is on.
  function showPerkNudge() {
    if (pkSeen || pkNudged || pkNudge || LHM.reduce) return;
    const on = perksOn();
    if (!(on.park || on.kids)) return;
    pkNudged = true;
    store.set('pkNudged', true);
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'pk-nudge';
    el.innerHTML = `🎟 <span><b>New:</b> free parking${on.kids ? " and kids' play area" : ''} tokens</span>`;
    el.addEventListener('click', () => { hidePerkNudge(); openPerks(); });
    document.body.appendChild(el);
    pkNudge = el;
    setTimeout(hidePerkNudge, 7000);
  }

  const openPerks = () => {
    const on = perksOn();
    if (pkView === 'park' && !on.park) pkView = on.kids ? 'kids' : 'mine';
    if (pkView === 'kids' && !on.kids) pkView = on.park ? 'park' : 'mine';
    if (!pkSeen) {
      pkSeen = true;
      store.set('pkSeen', true);
      hidePerkNudge();
      perkAttention();
    }
    openDrawer('perksDrawer');
    // A single spring jiggle of the ticket as the drawer opens.
    const tbtn = $('#perksBtn');
    if (tbtn) LHM.play(tbtn, [{ transform: 'none' }, { transform: 'scale(1.14) rotate(-8deg)' }, { transform: 'none' }], { duration: 500 });
  };
  $('#perksBtn').addEventListener('click', openPerks);

  function applyPerksCfg() {
    const on = perksOn();
    const show = on.park || on.kids || parkTok.length || kidsTok.length;
    $('#perksBtn').hidden = !show;
    perkAttention();
    if (!show) hidePerkNudge();
    else showPerkNudge();
    if ($('#perksDrawer').classList.contains('open')) renderPerks();
  }
  LH.on('pkcfg', applyPerksCfg);
  // The live play timer and the "parked for" line follow the clock while the drawer is open.
  setInterval(() => { if ($('#perksDrawer').classList.contains('open') && pkView === 'mine') renderPerks(); }, 30000);

  LH.on('pkstatus', ({ id, s, ts }) => {
    const t = parkTok.find((x) => x.id === id);
    if (!t || ts < t.statusTs) return;
    t.status = s; t.statusTs = ts;
    saveParkTok();
    toast(`Parking token ${id}: ${PKS[s].label}`, 'ok');
    perkBump();
    if ($('#perksDrawer').classList.contains('open') && pkView === 'mine') renderPerks();
    else $('#perksDot').hidden = false;
  });
  LH.on('kdstatus', ({ id, s, r, ts, ps, pe }) => {
    const t = kidsTok.find((x) => x.id === id);
    if (!t || ts < t.statusTs) return;
    const changed = t.status !== s;
    t.status = s; t.statusTs = ts; t.reason = r || '';
    if (ps) t.ps = ps;
    if (pe) t.pe = pe;
    saveKidsTok();
    if (changed) {
      toast(`Play-area token ${id}: ${KDS[s].short}`, s === 'declined' || s === 'cancelled' ? 'bad' : 'ok');
      perkBump();
      if (!$('#perksDrawer').classList.contains('open')) $('#perksDot').hidden = false;
    }
    if ($('#perksDrawer').classList.contains('open') && pkView === 'mine') renderPerks();
  });

  /* ---------- Live events from the admin console ---------- */
  LH.on('status', ({ id, s, r, ts }) => {
    const o = orders.find((x) => x.id === id);
    if (!o || ts < o.statusTs) return;
    const changed = o.status !== s;
    o.status = s; o.statusTs = ts; o.reason = r || '';
    if (s === 'completed' || s === 'rejected') delete o.otp;
    saveOrders();
    if (s === 'completed' || s === 'rejected') riders.delete(id);
    if (changed) {
      toast(`Order ${id}: ${LH.statusLabel(o, s, r)}${s === 'ready' ? (o.svc === 'deliver' ? ' - packed and about to leave!' : ' - come and get it!') : s === 'out' ? ` 🛵 - track it live in My orders${o.otp ? `. Your delivery code is ${o.otp}` : ''}` : s === 'completed' && !o.fb ? ' - how was it? Rate it in My orders' : ''}`, s === 'rejected' ? 'bad' : 'ok');
      if (s === 'ready' && o.svc !== 'deliver') confetti();
      // Steam rising off the tracker while the kitchen is cooking: the logo's other motif.
      if (s === 'cooking') { const t = document.querySelector('#trackView .tracker') || document.getElementById('ordersDrawer'); if (t) LHM.steamAt(t); }
      if (!$('#ordersDrawer').classList.contains('open')) $('#ordersDot').hidden = false;
    }
    if ($('#ordersDrawer').classList.contains('open')) renderOrders();
    if (changed) celebrateStatus(id, s);
    if (trackId === id) { drawRider(); renderTrack(); }
  });
  // The tracker fills to the new step, the badge flips over and the card rings once.
  function celebrateStatus(id, s) {
    LHM.haptic(s === 'rejected' ? [40, 60, 40] : [16, 50, 16]);
    const card = $(`.order-card[data-id="${CSS.escape(id)}"]`);
    if (!card || !card.offsetParent) return;
    card.classList.remove('lhm-hit'); void card.offsetWidth; card.classList.add('lhm-hit');
    LHM.play($('.badge', card), [{ transform: 'perspective(20rem) rotateX(95deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { spring: 'bounce' });
    const done = $$('.st.done', card).pop();
    const st = $('.st.now', card) || done;
    if (done) LHM.play(done, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { pseudoElement: '::before', spring: 'soft' });
    if (st) {
      LHM.play($('i', st), [{ transform: 'scale(.3) rotate(-90deg)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 220 });
      setTimeout(() => { if (st.isConnected) LHM.burstAt($('i', st), { count: s === 'completed' || s === 'ready' ? 26 : 14, speed: 4.5, size: 2.6 }); }, 380);
    }
  }
  LH.on('loc', ({ id, lat, lng, acc, lts }) => {
    const o = orders.find((x) => x.id === id);
    if (!o || o.svc !== 'deliver' || ['completed', 'rejected'].includes(o.status)) return;
    const prev = riders.get(id);
    if (prev && prev.lts > lts) return;
    riders.set(id, { lat, lng, acc, lts: lts || Date.now() });
    if ($('#ordersDrawer').classList.contains('open')) renderOrders();
    if (trackId === id) { drawRider(); renderTrack(); }
  });
  LH.on('pay', ({ id, v, ts }) => {
    const o = orders.find((x) => x.id === id);
    if (!o || ts < (o.payTs || 0)) return;
    o.payVerified = v; o.payTs = ts; saveOrders();
    if ($('#ordersDrawer').classList.contains('open')) renderOrders();
  });
  LH.on('cfg', applyCfg);
  LH.on('menu', () => {
    const before = Object.keys(cart).length;
    cart = Object.fromEntries(Object.entries(cart && typeof cart === 'object' ? cart : {}).filter(([id, q]) => orderable(id) && Number.isInteger(q) && q > 0 && q <= 25));
    if (Object.keys(cart).length !== before) { saveCart(); toast('Some items in your cart are no longer on the menu.', 'bad'); }
    buildMenu();
    applyFilters();
    syncMenuText();
    $$('[data-stat]').forEach((el) => { el.textContent = el.dataset.count; });
    buildMarquee();
    renderCartUI();
  });
  LH.on('relay', ({ ops, queued }) => {
    const pill = $('#livePill');
    pill.classList.toggle('up', ops);
    pill.classList.toggle('down', !ops);
    $('span', pill).textContent = ops ? (queued ? `Sending ${queued}` : 'Live') : (queued ? `Offline - ${queued} queued` : 'Reconnecting');
  });

  // Showing an announcement cancels any in-flight exit; hiding plays one first.
  function showBanner(banner, text, cls) {
    if (banner.dataset.ogHiding) { delete banner.dataset.ogHiding; banner.getAnimations().forEach((a) => a.cancel()); }
    banner.hidden = false; banner.className = cls; banner.textContent = text;
  }

  function applyCfg() {
    const cfg = LH.getCfg();
    const banner = $('#banner');
    if (!cfg.open) showBanner(banner, "We're closed for orders right now. Browse the menu and come back soon!", 'banner');
    else if (cfg.note) showBanner(banner, cfg.note, 'banner info');
    else if (!banner.hidden) { if (!banner.dataset.ogHiding) LHM.hide(banner, () => { banner.hidden = true; }, { frames: [{ opacity: 1, transform: 'translate(-50%,0)' }, { opacity: 0, transform: 'translate(-50%,-10px)' }], ms: 240 }); }
    $('#prepStat').textContent = `~${cfg.prep}m`;
    const dn = $('#delivNote');
    if (dn) dn.hidden = !cfg.del;
    $$('.card').forEach((c) => updateCard(c.dataset.id));
    renderCartUI();
    if (checkout && service === 'deliver' && $('#fDeliver')) { renderGeo(); if (cfg.del) mountPick(); }
  }

  /* ---------- Visual flourishes ---------- */
  // Reveals are owned by motion.js (LHM.reveal); there is exactly one observer.

  function buildMarquee() {
    const shown = [...ITEMS.values()].filter((i) => !i.hide);
    const names = shown.filter((i) => i.best).concat(shown.filter((i, n) => n % 7 === 0));
    // A kitchen pass: each dish is a chip with its art, name and price, tinted by its section hue.
    const row = names.map((i) => `<span class="mq-item" style="--h:${hueOf(i.cat)}"><b aria-hidden="true">${i.icon}</b><span class="mq-name">${esc(i.name)}</span><span class="mq-price">${fmt(i.price)}</span></span>`).join('');
    // The free amenities ride along as advertisements.
    const amen = [['🅿️', 'Free parking'], ['🧸', "Free kids' play area"], ['💧', 'Free drinking water'], ['🚻', 'Free toilets']]
      .map(([i, n]) => `<span class="mq-item mq-amen" style="--h:14"><b aria-hidden="true">${i}</b><span class="mq-name">${n}</span><span class="mq-price">FREE</span></span>`).join('');
    const lane = $('#marquee');
    const half = amen + row;
    lane.innerHTML = half + half;
    // Constant speed no matter how long the menu gets: ~85px/s, measured once the lane is laid out.
    requestAnimationFrame(() => {
      const w = lane.scrollWidth / 2;
      if (w > 0) lane.style.setProperty('--mq-dur', `${Math.max(24, Math.round(w / 85))}s`);
    });
  }

  // Item and category counts in the hero follow the live menu.
  function syncMenuText() {
    const s = { items: [...ITEMS.values()].filter((i) => !i.hide).length, cats: MENU.filter((c) => c.items.length).length };
    const lead = $('#menuCount');
    if (lead) lead.textContent = s.items;
    $('#search').placeholder = `Search ${s.items} dishes and drinks...`;
    $$('[data-stat]').forEach((el) => { el.dataset.count = s[el.dataset.stat]; });
  }

  function setupHero() {
    // 8 balanced orbital positions framing the 3D centerpiece without obscuring it.
    const orbit = [
      ['🍔', 8, 12, 34, 4.6, '0px'], ['☕', 78, 10, 32, 5.2, '0px'],
      ['🌯', 84, 52, 30, 6.0, '0px'], ['🍟', 6, 62, 32, 5.4, '0px'],
      ['🥟', 22, 82, 26, 6.4, '0.8px'], ['🥭', 70, 78, 28, 4.8, '0px'],
      ['🍫', 14, 36, 24, 7.0, '1px'], ['🥗', 82, 30, 24, 6.6, '1px']
    ];
    $('#floaters').innerHTML = orbit.map(([e, x, y, s, d, b]) => `<span style="--x:${x}%;--y:${y}%;--s:${s}px;--d:${d}s;--b:${b}">${e}</span>`).join('');
    buildMarquee();
    syncMenuText();
    // Real counts are known now: re-run the one number animation with live values.
    $$('[data-count]').forEach((el) => { delete el.dataset.counted; LHM.release(el, 'count'); });
    LHM.countAll();
    requestAnimationFrame(() => $$('.hero .reveal').forEach((el) => el.classList.add('in')));
  }

  // Card tilt and the spotlight are owned by motion.js (one pointer writer).


  window.addEventListener('scroll', () => $('#topbar').classList.toggle('scrolled', scrollY > 10), { passive: true });

  function syncStickyOffsets() {
    const bar = $('#topbar');
    const chips = $('#chips');
    const root = document.documentElement.style;
    root.setProperty('--topbar-h', `${getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0}px`);
    root.setProperty('--chips-h', `${chips.offsetHeight}px`);
  }

  function spy() {
    syncStickyOffsets();
    if ('ResizeObserver' in window) new ResizeObserver(syncStickyOffsets).observe($('#topbar'));
    addEventListener('resize', syncStickyOffsets, { passive: true });
    const chipBar = $('#chips');
    let current = null;
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting || e.target.dataset.cat === current) return;
        current = e.target.dataset.cat;
        $$('.chip').forEach((c) => c.classList.toggle('on', c.dataset.cat === current));
        const on = $('.chip.on');
        if (on) chipBar.scrollTo({ left: on.offsetLeft - (chipBar.clientWidth - on.offsetWidth) / 2, behavior: 'auto' });
        moveChipInk();
      });
    }, { rootMargin: `-${Math.round((parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 140) + 8)}px 0px -65% 0px` });
    $$('.cat').forEach((s) => io.observe(s));
    catIO = io;
    let inkT = 0;
    addEventListener('resize', () => { clearTimeout(inkT); inkT = setTimeout(moveChipInk, 200); }, { passive: true });
    moveChipInk();
    addEventListener('scroll', () => {
      if (innerHeight + scrollY < document.documentElement.scrollHeight - 4) return;
      const last = [...$$('.cat')].reverse().find((s) => !s.hidden && s.offsetParent);
      if (!last || last.dataset.cat === current) return;
      current = last.dataset.cat;
      $$('.chip').forEach((c) => c.classList.toggle('on', c.dataset.cat === current));
      const on = $('.chip.on');
      if (on) chipBar.scrollTo({ left: on.offsetLeft - (chipBar.clientWidth - on.offsetWidth) / 2, behavior: 'auto' });
      moveChipInk();
    }, { passive: true });
  }

  const confetti = () => LHM.confetti();

  // Headline words rise out of a mask one after another; each word of the gold line keeps its own gradient.
  function splitHeadline() {
    const h1 = $('.hero h1');
    if (!h1 || reduceMotion) return;
    let i = 0;
    const word = (text, em) => {
      const w = document.createElement('span');
      w.className = 'lhm-w';
      const inner = document.createElement('span');
      inner.style.setProperty('--i', i++);
      if (em) { const e = em.cloneNode(false); e.textContent = text; inner.appendChild(e); } else inner.textContent = text;
      w.appendChild(inner);
      return w;
    };
    const split = (text, em) => {
      const frag = document.createDocumentFragment();
      text.split(/(\s+)/).forEach((p) => { if (p) frag.append(/^\s+$/.test(p) ? p : word(p, em)); });
      return frag;
    };
    [...h1.childNodes].forEach((n) => {
      if (n.nodeType === 3) n.replaceWith(split(n.textContent));
      else if (n.nodeName === 'EM') n.replaceWith(split(n.textContent, n));
    });
  }

  /* ---------- Boot ---------- */
  buildMenu();
  filterNow();
  splitHeadline();
  setupHero();
  LHM.stagger($$('#chips .chip:not([hidden])'), [{ transform: 'translateY(.9rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 450, gap: 40, max: 14, spring: 'snap' });
  spy();
  applyCfg();
  applyEvCfg();
  applyPerksCfg();
  renderCartUI();
  window.addEventListener('storage', () => { orders = loadOrders(orders); });
  goTo(location.hash);
  initPush();
  window.__lh = { get cart() { return cart; }, get orders() { return orders; }, get events() { return events; }, get tokens() { return [...parkTok, ...kidsTok]; } };
})();
