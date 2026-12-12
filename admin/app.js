/* OG Box admin console */
(() => {
  'use strict';
  const LH = window.LH;
  const LHM = window.LHM;
  const { MENU, ITEMS, STATUS, NEXT, fmt, esc, store } = LH;
  LH.init('admin');

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  let _lastErrToast = 0;
  const _onErr = (msg) => {
    if (!msg || /unavailable|offline|cancelled|AbortError|ResizeObserver/i.test(msg)) return;
    if (Date.now() - _lastErrToast < 5000) return;
    _lastErrToast = Date.now();
    try { toast('Something went wrong. Please retry or refresh.', 'bad'); } catch (_) {}
  };
  window.addEventListener('error', (e) => _onErr(e && e.message));
  window.addEventListener('unhandledrejection', (e) => _onErr(e && e.reason && (e.reason.message || String(e.reason))));
  const IDLE_MS = 90 * 60 * 1000;
  const OWNER_EMAIL = 'andrewvijaykumar123@gmail.com';
  let lastTouch = 0;
  const touch = (force) => { const n = Date.now(); if (force || n - lastTouch > 10000) { lastTouch = n; store.set('lastActive', n); } };
  const idleLeft = () => Number(store.get('lastActive', 0)) + IDLE_MS - Date.now();

  /* ---------- Theme (admin-controlled for both Storefront & Admin Console via config/store) ---------- */
  let activeTheme = '';
  const applyAppTheme = (id, originEl = null) => {
    const nextId = LH.validTheme(id);
    if (nextId === activeTheme) return;
    const prev = activeTheme;
    activeTheme = nextId;
    const next = () => LH.applyTheme(nextId);
    if (!originEl || !prev || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches || document.visibilityState !== 'visible') { next(); return; }
    const r = originEl.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.documentElement.classList.add('vt-theme');
    const t = document.startViewTransition(next);
    t.ready.then(() => document.documentElement.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${end}px at ${x}px ${y}px)`] }, { duration: 650, easing: 'cubic-bezier(.22,.8,.24,1)', pseudoElement: '::view-transition-new(root)' })).catch(() => {});
    t.finished.then(() => document.documentElement.classList.remove('vt-theme'), () => document.documentElement.classList.remove('vt-theme'));
  };
  applyAppTheme(LH.getCfg().theme);
  LH.on('cfg', (cfg) => applyAppTheme(cfg && cfg.theme));

  const themeCardsHtml = (cur) => LH.THEMES.map((t) => {
    const on = t.id === cur;
    return `<button type="button" class="theme-card${on ? ' on' : ''}" data-pick-theme="${t.id}" role="radio" aria-checked="${on}">
      <div class="theme-card-top">
        <span class="theme-swatches" aria-hidden="true">${t.swatches.map((c) => `<i style="background:${c}"></i>`).join('')}</span>
        <span class="theme-badge">${on ? 'Active' : t.mode}</span>
      </div>
      <b>${esc(t.name)}</b>
      <small>${esc(t.desc)}</small>
    </button>`;
  }).join('');

  function selectTheme(id, originEl = null) {
    const nextId = LH.validTheme(id);
    draft.theme = nextId;
    applyAppTheme(nextId, originEl);
    renderThemeGrid();
    pushConfig(120);
  }

  function renderThemeGrid() {
    const grid = $('#themeGrid');
    if (grid) grid.innerHTML = themeCardsHtml(draft.theme);
    const mgrid = $('#themeModalGrid');
    if (mgrid) mgrid.innerHTML = themeCardsHtml(draft.theme);
  }

  function openThemeModal() {
    openModal(`<div class="theme-modal"><h3>Application theme</h3>
      <p class="muted" style="margin:.25rem 0 0">Applies live to both the Storefront and Admin Console.</p>
      <div class="theme-grid" id="themeModalGrid" role="radiogroup" aria-label="Application theme">${themeCardsHtml(draft.theme)}</div>
      <div class="theme-modal-foot"><button type="button" class="btn primary sm" data-modal-close>Done</button></div></div>`);
    $('#themeModalGrid').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pick-theme]');
      if (btn) selectTheme(btn.dataset.pickTheme, btn);
    });
  }

  $('#themeBtn').addEventListener('click', () => openThemeModal());
  $('#themeGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-theme]');
    if (btn) selectTheme(btn.dataset.pickTheme, btn);
  });

  /* ---------- Toasts and modal ---------- */
  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => LHM.dismiss(el), 3800);
  }
  let modalReturnFocus = null;
  const openModal = (html) => {
    const m = $('#modal');
    if (m.hidden) modalReturnFocus = document.activeElement;
    if (m.dataset.ogHiding) { delete m.dataset.ogHiding; m.getAnimations({ subtree: true }).forEach((a) => a.cancel()); }
    $('#modalCard').innerHTML = html;
    const h = $('#modalCard h3');
    if (h) { h.id = 'modalTitle'; m.setAttribute('aria-labelledby', 'modalTitle'); }
    else m.setAttribute('aria-label', 'Dialog');
    m.hidden = false;
    $('#app').inert = true;
    const b = $('#modalCard [autofocus]') || $('#modalCard button, #modalCard input, #modalCard select, #modalCard textarea');
    if (b) b.focus();
  };
  const closeModal = () => {
    const m = $('#modal');
    if (m.hidden || m.dataset.ogHiding) return;
    const back = modalReturnFocus;
    modalReturnFocus = null;
    LHM.hide(m, () => {
      m.hidden = true;
      $('#app').inert = false;
      if (back && back.isConnected && typeof back.focus === 'function') back.focus();
    }, { frames: [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.98) translateY(.5rem)' }], ms: 220 });
  };
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-modal-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => {
    const m = $('#modal');
    if (e.key === 'Escape') { if (!m.hidden) { e.preventDefault(); closeModal(); } return; }
    if (e.key !== 'Tab' || m.hidden) return;
    const items = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', m)
      .filter((el) => el.offsetParent !== null && !el.inert);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !m.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || !m.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
  });

  /* ---------- Login (Firebase Authentication) ---------- */
  const lockMsg = (t) => { $('#lockMsg').textContent = t; };
  $('#pwToggle').addEventListener('click', () => { const i = $('#pw'); i.type = i.type === 'password' ? 'text' : 'password'; });
  const AUTH_ERRORS = {
    'auth/invalid-credential': 'Incorrect username or password.', 'auth/wrong-password': 'Incorrect username or password.', 'auth/user-not-found': 'Incorrect username or password.',
    'auth/invalid-email': 'Enter your username or email address.', 'auth/too-many-requests': 'Too many attempts. Try again later.',
    'auth/network-request-failed': 'No connection. Check your internet and try again.', 'auth/operation-not-allowed': 'Email/password sign-in is not enabled in Firebase.',
    'auth/unauthorized-domain': 'This site is not an authorized domain in Firebase.'
  };

  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const until = Number(store.get('lockUntil', 0));
    if (Date.now() < until) { lockMsg(`Too many attempts. Try again in ${Math.ceil((until - Date.now()) / 1000)}s.`); return; }
    const btn = $('#loginBtn');
    btn.disabled = true; btn.textContent = 'Signing in...'; lockMsg('');
    try {
      // A plain username (no @) is an account on the reserved .invalid domain, which can never receive mail.
      const who = $('#email').value.trim();
      await LH.admin.signIn(who.includes('@') ? who : `${who.toLowerCase()}@ogbox.invalid`, $('#pw').value);
      $('#pw').value = '';
      store.del('fails');
      touch(true);
      start();
    } catch (err) {
      const fails = Number(store.get('fails', 0)) + 1;
      store.set('fails', fails);
      if (fails >= 5) { store.set('lockUntil', Date.now() + 30000 * Math.min(8, fails - 4)); lockMsg('Too many attempts. Locked for a short while.'); }
      else lockMsg(AUTH_ERRORS[err && err.code] || `Sign-in failed${err && err.code ? ` (${err.code})` : ''}.`);
      const card = $('.lock-card'); card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    } finally { btn.disabled = false; btn.textContent = 'Sign in'; }
  });

  async function lock() {
    try { await LH.admin.signOut(); } catch (e) { /* ignore */ }
    ['lastActive', 'orders', 'fbk', 'evk', 'evmeta', 'meta', 'ghToken', 'parkk', 'kidk', 'tkmeta', 'mailSent', 'otpTry', 'rideIds', 'clearTs', 'wipeTs', 'fbSeen'].forEach((k) => store.del(k));
    store.set('purgeIdb', 1);
    location.reload();
  }
  // Firestore's offline cache holds customer details; it is removed on the next load, before Firestore opens it.
  async function purgeCache() {
    if (!store.get('purgeIdb', 0)) return;
    try {
      const names = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name || '').filter((n) => n.startsWith('firestore/')) : [];
      await Promise.all(names.map((n) => new Promise((done) => { const r = indexedDB.deleteDatabase(n); r.onsuccess = r.onerror = r.onblocked = () => done(); })));
    } catch (e) { /* best effort */ }
    store.del('purgeIdb');
  }
  $('#lockBtn').addEventListener('click', lock);
  $('#lockBtn2').addEventListener('click', lock);

  (async () => {
    await purgeCache();
    try {
      const user = await LH.admin.current();
      if (user && idleLeft() > 0) { touch(true); start(); return; }
      if (user) { await LH.admin.signOut(); store.set('purgeIdb', 1); }
    } catch (e) { /* not signed in */ }
    $('#lock').hidden = false;
    LHM.stagger($$('#loginForm > *'), [{ transform: 'translateY(.9rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 60, gap: 45, spring: 'snap' });
    $('#email').focus();
  })();
  /* ---------- Data ---------- */
  let orders = new Map();
  let meta = {};
  let clearTs = 0, wipeTs = 0;
  let started = false;
  let soundOn = store.get('sound', true);
  let draft = null;
  let draftTimer = null;
  const fresh = new Set();
  const feedback = new Map();
  let fbErr = '';
  let fbSeen = Number(store.get('fbSeen', 0)) || 0;
  let fbNewSince = fbSeen;
  const saveFeedback = () => store.set('fbk', [...feedback.values()].sort((a, b) => b.ts - a.ts).slice(0, 500));
  const evk = new Map();
  let evMeta = {};
  let evErr = '';
  const saveEv = () => store.set('evk', [...evk.values()].sort((a, b) => b.ts - a.ts).slice(0, 500));
  const saveEvMeta = () => store.set('evmeta', evMeta);
  const evStatusOf = (id) => (evMeta[id] && evMeta[id].s) || 'pending';
  // Free perks: parking tokens (parkk) and kids play-area tokens (kidk), with the status the admin last set.
  const parkk = new Map();
  const kidk = new Map();
  let pkMeta = {};
  let kdMeta = {};
  let tkErr = '';
  const savePark = () => store.set('parkk', [...parkk.values()].sort((a, b) => b.ts - a.ts).slice(0, 500));
  const saveKid = () => store.set('kidk', [...kidk.values()].sort((a, b) => b.ts - a.ts).slice(0, 500));
  const saveTkMeta = () => store.set('tkmeta', { pk: pkMeta, kd: kdMeta });
  const pkStatusOf = (id) => (pkMeta[id] && pkMeta[id].s) || 'active';
  const kdStatusOf = (id) => (kdMeta[id] && kdMeta[id].s) || 'pending';
  const saveOrders = () => store.set('orders', [...orders.values()].sort((a, b) => b.ts - a.ts).slice(0, 1500));
  const saveMeta = () => store.set('meta', meta);
  // Saved status data is device storage, so keep only well-formed entries.
  const savedMeta = (raw, states, events) => {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.entries(raw).forEach(([id, m]) => {
      if (!(events ? LH.validEventId(id) : LH.validId(id)) || !m || typeof m !== 'object' || Array.isArray(m)) return;
      const c = { ...m };
      if (c.s !== undefined && !(typeof c.s === 'string' && Object.hasOwn(states, c.s))) delete c.s;
      if (events && c.mv !== undefined) { const mv = LH.validMove(c.mv); if (mv) c.mv = mv; else delete c.mv; }
      out[id] = c;
    });
    return out;
  };
  const statusOf = (id) => (meta[id] && meta[id].s) || 'pending';
  // Saved token status data: like savedMeta but for PK-/KD- ids, keeping the play start/end times for the timer.
  const savedTokenMeta = (raw, states, valid) => {
    const out = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    Object.entries(raw).forEach(([id, m]) => {
      if (!valid(id) || !m || typeof m !== 'object' || Array.isArray(m)) return;
      const c = { ...m };
      if (c.s !== undefined && !(typeof c.s === 'string' && Object.hasOwn(states, c.s))) delete c.s;
      ['sts', 'ps', 'pe'].forEach((k) => { if (c[k] !== undefined && !Number.isFinite(Number(c[k]))) delete c[k]; });
      out[id] = c;
    });
    return out;
  };
  const startOfToday = () => {
    const key = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
    return Date.parse(`${key}T00:00:00Z`) - 330 * 60000;
  };
  const money = (arr) => arr.reduce((s, o) => s + o.total, 0);

  function start() {
    if (started) return;
    started = true;
    store.del('ghToken'); // the relay does the sending now; an old pasted token is no longer needed
    const ico = !$('#lock').hidden && $('.lock-ico');
    const from = ico && ico.getBoundingClientRect();
    $('#lock').hidden = true;
    $('#app').hidden = false;
    // Unlocking opens the console as a circle growing out of the laurel.
    if (from) {
      const x = from.left + from.width / 2, y = from.top + from.height / 2;
      LHM.wipe($('#app'), x, y);
      LHM.haptic([10, 40, 18]);
    }
    // The console settles in: the nav rail lands in a soft stagger, once per unlock.
    LHM.stagger($$('#nav button'), [{ transform: 'translateY(1.2rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 140, gap: 40, max: 9, spring: 'snap' });
    addEventListener('resize', moveInk, { passive: true });
    ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll'].forEach((ev) => window.addEventListener(ev, () => touch(), { passive: true, capture: true }));
    const checkIdle = () => { if (idleLeft() <= 0) lock(); };
    setInterval(checkIdle, 15000);
    document.addEventListener('visibilitychange', checkIdle);

    clearTs = Number(store.get('clearTs', 0)) || 0;
    wipeTs = Number(store.get('wipeTs', 0)) || 0;
    meta = savedMeta(store.get('meta', {}), STATUS, false);
    store.get('orders', []).forEach((o) => { const v = LH.validateOrder(o); if (v && v.ts > clearTs) orders.set(v.id, v); });
    draft = readDraft();
    store.get('fbk', []).forEach((x) => { const f = LH.validateFeedback(x); if (f && f.ts > wipeTs) feedback.set(f.id, f); });
    store.get('evk', []).forEach((x) => { const v = LH.validateEvent(x); if (v && v.ts > wipeTs) evk.set(v.id, v); });
    evMeta = savedMeta(store.get('evmeta', {}), LH.EVENT_STATUS, true);
    store.get('parkk', []).forEach((x) => { const v = LH.validateParking(x); if (v && v.ts > wipeTs) parkk.set(v.id, v); });
    store.get('kidk', []).forEach((x) => { const v = LH.validateKids(x); if (v && v.ts > wipeTs) kidk.set(v.id, v); });
    const tkRaw = store.get('tkmeta', {});
    pkMeta = savedTokenMeta(tkRaw && tkRaw.pk, LH.PARK_STATUS, LH.validParkingId);
    kdMeta = savedTokenMeta(tkRaw && tkRaw.kd, LH.KIDS_STATUS, LH.validKidsId);

    buildMenuAdmin();
    wireUI();
    window.LHCounter.mount({ toast, openModal, closeModal, getOrders: () => orders, statusOf, paid: isPaid, printInvoice, askReject });
    renderAll();
    ensureWatch();
    renderRide();
    initPush();
    setInterval(rideTick, 5000);
    LH.connect('orders');
    LH.connect('ops');
    LH.connect('feedback');
    LH.connect('events');
    LH.connect('tokens');
    setInterval(() => { if (!document.hidden) renderBoard(); }, 30000);
    // An online order that nobody has accepted or rejected sounds a high-pitched alert every 5 seconds (for up to 24 hours) so it is never missed.
    let nagTick = 0;
    setInterval(() => {
      const waiting = [...orders.values()].filter((o) => o.src !== 'counter' && statusOf(o.id) === 'pending' && Date.now() - o.ts < 24 * 3600000).length;
      if (!waiting) { nagTick = 0; return; }
      const msg = `${waiting} order${waiting === 1 ? ' is' : 's are'} waiting to be accepted`;
      chime();
      if (nagTick++ % 6 === 0) toast(msg, 'bad');
      if (document.hidden) {
        document.title = `(${waiting}) ${baseTitle}`;
        if ('Notification' in window && Notification.permission === 'granted') { try { new Notification('OG Box', { body: msg, tag: 'pending-orders', renotify: true }); } catch (e) { /* ignore */ } }
      }
    }, 5000);
  }

  // Sold-out marks for products no longer on the menu are dropped, so the count matches what customers see.
  const readDraft = () => { const c = LH.getCfg(); return { open: c.open, oos: new Set(c.oos.filter((id) => ITEMS.has(id) && !ITEMS.get(id).gone)), prep: c.prep, note: c.note, del: !!c.del, theme: LH.validTheme(c.theme) }; };

  /* ---------- Realtime events ---------- */
  LH.on('order', (o) => {
    if (o.ts <= clearTs || orders.has(o.id)) return;
    orders.set(o.id, o);
    saveOrders();
    const live = Date.now() - o.ts < 3 * 60 * 1000;
    if (live && o.src !== 'counter') { fresh.add(o.id); announce(o); }
    if (Date.now() - o.ts < MAIL_FRESH_MS) mailOrder(o.id);
    scheduleRender();
  });
  LH.on('status', ({ id, s, r, ts, how }) => {
    const m = meta[id] || (meta[id] = {});
    if (ts < (m.sts || 0)) return;
    const wasLive = m.s !== 'rejected';
    m.s = s; m.r = r; m.sts = ts;
    if (how) m.how = how; else delete m.how;
    if (s !== 'out') delete m.loc;
    saveMeta(); pruneRide(); scheduleRender();
    if (wasLive && s === 'rejected' && r === LH.CANCEL.REASON && Date.now() - ts < 5 * 60 * 1000) {
      fresh.delete(id);
      chime();
      toast(`Order ${id} was cancelled by the customer`, 'bad');
    }
    if (Date.now() - ts < MAIL_FRESH_MS) mailOrder(id);
  });
  LH.on('loc', ({ id, lat, lng, acc, lts }) => {
    const m = meta[id] || (meta[id] = {});
    if (m.s && m.s !== 'out') return;
    if (m.loc && m.loc.lts > lts) return;
    m.loc = { lat, lng, acc, lts: lts || Date.now() };
    saveMeta();
    scheduleRender();
  });
  LH.on('pay', ({ id, v, ts }) => {
    const m = meta[id] || (meta[id] = {});
    if (ts < (m.pts || 0)) return;
    m.v = v; m.pts = ts; saveMeta(); scheduleRender();
  });
  LH.on('clear', ({ ts }) => {
    if (ts <= clearTs) return;
    clearTs = ts; store.set('clearTs', ts);
    [...orders.values()].forEach((o) => { if (o.ts <= ts) { orders.delete(o.id); delete meta[o.id]; } });
    saveOrders(); saveMeta(); scheduleRender();
  });
  // Drops saved copies of feedback and bookings older than the storefront wipe.
  function applyWipe(ts) {
    if (ts > wipeTs) { wipeTs = ts; store.set('wipeTs', ts); }
    [...feedback.values()].forEach((f) => { if (f.ts <= ts) feedback.delete(f.id); });
    [...evk.values()].forEach((e) => { if (e.ts <= ts) { evk.delete(e.id); delete evMeta[e.id]; } });
    [...parkk.values()].forEach((p) => { if (p.ts <= ts) { parkk.delete(p.id); delete pkMeta[p.id]; } });
    [...kidk.values()].forEach((k) => { if (k.ts <= ts) { kidk.delete(k.id); delete kdMeta[k.id]; } });
    saveFeedback(); saveEv(); saveEvMeta(); savePark(); saveKid(); saveTkMeta(); scheduleRender();
  }
  LH.on('wipe', ({ ts }) => applyWipe(ts));
  LH.on('cfg', () => { if (!draftTimer) { draft = readDraft(); renderConfig(); } });
  LH.on('relay', renderConn);
  LH.on('feedback', (f) => {
    const old = feedback.get(f.id);
    if (old && old.ts === f.ts && old.sr === f.sr && old.c === f.c) return;
    feedback.set(f.id, f);
    saveFeedback();
    if (!old && Date.now() - f.ts < 3 * 60 * 1000) { chime(); toast(`New feedback ${f.id} · ${f.n} · ${f.sr} of 5 stars`, f.sr <= 2 ? 'bad' : 'new'); }
    scheduleRender();
  });
  LH.on('fbsync', ({ ok, code }) => { fbErr = ok ? '' : code; renderFbState(); });
  LH.on('event', (e) => {
    if (evk.has(e.id)) return;
    const mv = (evMeta[e.id] || {}).mv;
    if (mv) e = LH.moveEvent(e, mv);
    evk.set(e.id, e);
    saveEv();
    if (Date.now() - e.ts < 3 * 60 * 1000) { chime(); toast(`New event booking ${e.id} · ${e.n} · ${evDay(e.d)}`, 'new'); }
    scheduleRender();
  });
  LH.on('evstatus', ({ id, s, r, ts, mv }) => {
    const m = evMeta[id] || (evMeta[id] = {});
    if (ts < (m.sts || 0)) return;
    m.s = s; m.r = r; m.sts = ts;
    if (mv) {
      m.mv = mv;
      const e = evk.get(id);
      if (e && (e.d !== mv.d || e.st !== mv.st || e.h !== mv.h)) { evk.set(id, LH.moveEvent(e, mv)); saveEv(); }
    }
    saveEvMeta(); scheduleRender();
  });
  LH.on('menu', () => {
    buildMenuAdmin();
    if (!draftTimer) draft = readDraft();
    renderConfig();
    scheduleRender();
  });
  LH.on('evcfg', scheduleRender);
  LH.on('evsync', ({ ok, code }) => { evErr = ok ? '' : code; renderEvState(); });
  LH.on('parking', (p) => {
    if (parkk.has(p.id)) return;
    parkk.set(p.id, p);
    savePark();
    if (Date.now() - p.ts < 3 * 60 * 1000) { chime(); toast(`New parking token ${p.id} · ${p.n}${p.veh ? ` · ${p.veh}` : ''}`, 'new'); }
    scheduleRender();
  });
  LH.on('kids', (k) => {
    if (kidk.has(k.id)) return;
    kidk.set(k.id, k);
    saveKid();
    if (Date.now() - k.ts < 3 * 60 * 1000) { chime(); toast(`New play-area request ${k.id} · ${k.n} · ${k.g} child${k.g === 1 ? '' : 'ren'}`, 'new'); }
    scheduleRender();
  });
  LH.on('pkstatus', ({ id, s, ts }) => {
    const m = pkMeta[id] || (pkMeta[id] = {});
    if (ts < (m.sts || 0)) return;
    m.s = s; m.sts = ts;
    saveTkMeta(); scheduleRender();
  });
  LH.on('kdstatus', ({ id, s, r, ts, ps, pe }) => {
    const m = kdMeta[id] || (kdMeta[id] = {});
    if (ts < (m.sts || 0)) return;
    m.s = s; m.r = r; m.sts = ts;
    if (ps) m.ps = ps;
    if (pe) m.pe = pe;
    saveTkMeta(); scheduleRender();
  });
  LH.on('tksync', ({ ok, code }) => { tkErr = ok ? '' : code; renderTkState(); });
  LH.on('pkcfg', scheduleRender);

  let renderQueued = false;
  function scheduleRender() { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; renderAll(); }); }

  /* ---------- Alerts ---------- */
  let audio = null;
  // High-pitched, piercing triple beep (2.4-3.1 kHz square wave) that carries over kitchen noise.
  function chime() {
    if (!soundOn) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      [[2400, 0], [3100, 0.14], [2400, 0.28], [3100, 0.42]].forEach(([f, t]) => {
        const o = audio.createOscillator(); const g = audio.createGain();
        o.type = 'square'; o.frequency.value = f; o.connect(g); g.connect(audio.destination);
        const at = audio.currentTime + t;
        g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.3, at + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.12);
        o.start(at); o.stop(at + 0.13);
      });
    } catch (e) { /* audio unavailable */ }
  }
  const baseTitle = document.title;
  function announce(o) {
    chime();
    toast(`New order ${o.id} · ${o.n} · ${fmt(o.total)}`, 'new');
    if (document.hidden) {
      document.title = `(New) ${baseTitle}`;
      if ('Notification' in window && Notification.permission === 'granted' && !store.get('pushAdmin', false)) { try { new Notification(`New order ${o.id}`, { body: `${o.n} · ${fmt(o.total)}` }); } catch (e) { /* ignore */ } }
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = baseTitle; });

  /* ---------- Actions ---------- */
  async function setStatus(id, s, reason = '', how = '') {
    const o = orders.get(id);
    if (!o || !LH.nextFor(o, statusOf(id)).includes(s)) return;
    // A delivery is only closed with the customer's code (or by an explicit manual close), whichever way the card was moved.
    if (o.svc === 'deliver' && s === 'completed' && !how) { askDeliveryClose(id); return; }
    try {
      await LH.publishAdmin({ k: 'st', id, s, r: reason, how });
      fresh.delete(id);
      if (s === 'out') {
        // Phones start sharing at once; on a desktop the rider's phone taps "Share location" instead.
        if (isMobileDevice()) startRide(id); else toast('Out for delivery. On the rider\'s phone, open this console and tap "Share location".', 'ok');
      }
      if (s === 'completed' || s === 'rejected') stopRide(id);
    } catch (e) { toast('Could not update the order.', 'bad'); }
  }

  /* Emails are sent by GitHub Actions. The relay (worker/relay.js) starts a run for any signed-in admin device; without it a per-device GitHub token is used, else a 15-minute schedule picks changes up. */
  const MAIL_RELAY = '/relay';
  const GH_REPO = 'andrewvijaykumar123/OG_BOX';
  let kickTimer = null;
  let mailErr = '';
  async function dispatchWorkflow(file, inputs) {
    mailErr = '';
    if (MAIL_RELAY) {
      const u = await LH.admin.current();
      if (!u) { mailErr = 'not signed in'; return false; }
      const r = await fetch(MAIL_RELAY, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await u.getIdToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ workflow: file, ...(inputs || {}) })
      });
      if (!r.ok) mailErr = `${r.status} ${(await r.text()).slice(0, 160)}`;
      return r.ok;
    }
    const tok = ''; // a GitHub token is never read from or kept in browser storage; dispatch goes through the relay above
    if (!tok) return null;
    const r = await fetch(`https://api.github.com/repos/${GH_REPO}/actions/workflows/${file}/dispatches`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${tok}`, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', ...(inputs ? { inputs } : {}) })
    });
    return r.status === 204;
  }
  function kickMailer() {
    if (!MAIL_RELAY) return;
    clearTimeout(kickTimer);
    kickTimer = setTimeout(async () => {
      let ok = false;
      try { ok = await dispatchWorkflow('mailer.yml'); } catch (e) { mailErr = 'network or CORS error'; }
      if (!ok) toast(`Could not start the email service now${mailErr ? ` (${mailErr})` : ''}. Emails will go out within 15 minutes.`, 'bad');
    }, 600);
  }

  /* Instant emails: the relay sends through ZeptoMail (Gmail only as a fallback) in a few seconds, as soon as an order arrives or changes status.
     If the relay cannot (not set up, rules not published, offline) the scheduled GitHub mailer picks the email up instead. */
  const MAIL_FRESH_MS = 10 * 60 * 1000;
  const mailSent = store.get('mailSent', {});
  const mailBusy = new Set();
  let mailOffUntil = 0;
  let mailMode = 'unknown'; // unknown | instant | fallback
  let mailVia = '';
  const saveMailSent = () => {
    const ids = Object.keys(mailSent);
    if (ids.length > 400) ids.slice(0, ids.length - 400).forEach((id) => delete mailSent[id]);
    store.set('mailSent', mailSent);
  };
  async function postMail(to, msg) {
    const u = await LH.admin.current();
    if (!u) return { ok: false, status: 401, detail: 'not signed in' };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(`${MAIL_RELAY}/send`, {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: `Bearer ${await u.getIdToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, subject: msg.subject, text: msg.text, html: msg.html })
      });
      return { ok: r.status === 204, status: r.status, via: r.headers.get('X-Mail-Via') || '', why: r.headers.get('X-Mail-Why') || '', detail: r.status === 204 ? '' : (await r.text()).slice(0, 160) };
    } catch (e) { return { ok: false, status: 0, detail: 'network or timeout' }; } finally { clearTimeout(timer); }
  }
  const setMailMode = (m, why) => { mailMode = m; mailErr = why || ''; if (typeof renderMail === 'function' && $('#mailState')) renderMail(); };

  async function mailOrder(id) {
    const first = orders.get(id);
    if (!MAIL_RELAY || !window.LHMail || mailBusy.has(id) || !first || !first.em) return;
    if (Date.now() < mailOffUntil) { kickMailer(); return; }
    mailBusy.add(id);
    try {
      for (let guard = 0; guard < 4; guard++) {
        const o = orders.get(id);
        if (!o || !o.em) break;
        const m = meta[id] || {};
        const done = mailSent[id] || (mailSent[id] = {});
        const job = window.LHMail.plan(LH, o, { s: statusOf(id), r: m.r, v: !!m.v }, done, { prep: LH.getCfg().prep })[0];
        if (!job) break;
        const [key, msg] = job;
        try {
          await LH.publishAdmin({ k: 'mailclaim', id, key });
        } catch (e) {
          if (e && e.code === 'permission-denied') {
            // Either another device already claimed it, or the new rules are not published yet; reading the claims tells which.
            const seen = await LH.publishAdmin({ k: 'mailseen', id });
            if (seen.includes(key)) { done[key] = Date.now(); saveMailSent(); continue; }
          }
          throw e;
        }
        const res = await postMail(o.em, msg);
        if (!res.ok) {
          try { await LH.publishAdmin({ k: 'mailrel', id, key }); } catch (e) { /* the scheduled mailer skips stale claims */ }
          mailOffUntil = Date.now() + ([400, 404, 405, 501].includes(res.status) ? 30 * 60000 : 60000);
          setMailMode('fallback', `${res.status || 'offline'} ${res.detail}`.trim());
          kickMailer();
          break;
        }
        done[key] = Date.now(); saveMailSent();
        mailVia = res.via === 'gmail' ? `sent through Gmail because ZeptoMail failed: ${res.why}` : '';
        setMailMode('instant');
        LH.publishAdmin({ k: 'mail', id, key }).catch(() => {});
      }
    } catch (e) {
      mailOffUntil = Date.now() + 5 * 60000;
      setMailMode('fallback', e && e.code === 'permission-denied' ? 'Firestore rules for email are not published yet' : 'could not reach the email service');
      kickMailer();
    } finally { mailBusy.delete(id); }
  }
  window.__lhMail = { mailOrder, get sent() { return mailSent; } };
  function renderMail() {
    const on = !!MAIL_RELAY;
    $('#mailState').textContent = mailMode === 'instant' ? `Instant emails are on: customers get them within seconds.${mailVia ? ` Last one ${mailVia}.` : ''}`
      : mailMode === 'fallback' ? `Instant sending is not available${mailErr ? ` (${mailErr})` : ''}, so emails go out through GitHub within about a minute.`
        : on ? 'Instant emails are on for this device.' : 'Instant emails are off. Emails go out within about 15 minutes.';
    $('#ghClear').hidden = true; $('#mailNow').hidden = !on; $('#reportNow').hidden = !on;
    if (MAIL_RELAY) { $('#ghToken').style.display = 'none'; $('#ghSave').hidden = true; }
  }
  async function runNow(btn, file, inputs, okMsg) {
    btn.disabled = true;
    try { const ok = await dispatchWorkflow(file, inputs); toast(ok ? okMsg : (MAIL_RELAY ? `Could not start it (${mailErr}).` : 'GitHub refused the request. Check the token.'), ok ? 'ok' : 'bad'); }
    catch (e) { toast(MAIL_RELAY ? 'Could not reach the email relay.' : 'Could not reach GitHub.', 'bad'); }
    btn.disabled = false;
  }
  async function togglePay(id) {
    try { await LH.publishAdmin({ k: 'pv', id, v: !(meta[id] && meta[id].v) }); } catch (e) { toast('Could not update payment.', 'bad'); }
  }
  // Switches publish almost at once (a short window still merges quick taps into one write); typing waits for a pause.
  function pushConfig(wait = 120) {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(async () => {
      draftTimer = null;
      try { await LH.publishAdmin({ k: 'cfg', open: draft.open, oos: [...draft.oos], prep: draft.prep, note: draft.note, del: draft.del, theme: draft.theme }); toast('Storefront updated', 'ok'); }
      catch (e) { toast('Could not publish the change.', 'bad'); }
    }, wait);
  }

  /* Delivery code check. Wrong codes are counted per order; after 5 the code entry is locked for 5 minutes (manual close stays available). */
  const OTP_MAX = 5, OTP_LOCK_MS = 5 * 60000;
  const otpTry = store.get('otpTry', {});
  const saveOtpTry = () => {
    const ids = Object.keys(otpTry);
    if (ids.length > 200) ids.slice(0, ids.length - 200).forEach((k) => delete otpTry[k]);
    store.set('otpTry', otpTry);
  };
  const otpLockLeft = (id) => Math.max(0, ((otpTry[id] && otpTry[id].until) || 0) - Date.now());

  function askDeliveryClose(id, manualOnly = false) {
    const o = orders.get(id);
    if (!o || o.svc !== 'deliver' || statusOf(id) !== 'out') return;
    const coded = LH.validOtp(o.otp);
    const manualView = () => {
      openModal(`<h3>Close ${esc(id)} manually?</h3><p class="muted" style="margin-bottom:16px">Use this only when the order has been handed over but the customer cannot give the code. It is recorded as closed manually.</p>
        <button class="btn primary" id="manualYes" style="width:100%;margin-bottom:8px">Yes, mark as delivered</button>
        <button class="btn ghost" id="manualBack" style="width:100%">${coded && !manualOnly ? 'Back to code' : 'Cancel'}</button>`);
      $('#manualYes').onclick = () => { closeModal(); setStatus(id, 'completed', '', 'manual'); };
      $('#manualBack').onclick = () => { if (coded && !manualOnly) codeView(); else closeModal(); };
    };
    const codeView = () => {
      openModal(`<h3>Deliver ${esc(id)}</h3>
        <p class="muted" style="margin-bottom:12px">Ask the customer for the 4-digit delivery code (in their app and order email) and enter it here.</p>
        <form id="otpForm" autocomplete="off" novalidate>
          <input id="otpIn" class="otp-in" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off" aria-label="Delivery code" placeholder="0000">
          <p class="otp-msg" id="otpMsg" role="alert"></p>
          <button class="btn primary" id="otpGo" type="submit" style="width:100%;margin-bottom:8px">Verify and mark delivered</button>
        </form>
        <button class="btn ghost" id="manualOpen" style="width:100%;margin-bottom:8px">Close manually</button>
        <button class="btn ghost" data-modal-close style="width:100%">Cancel</button>`);
      const input = $('#otpIn'), msg = $('#otpMsg'), go = $('#otpGo');
      const paint = () => {
        const left = otpLockLeft(id);
        input.disabled = go.disabled = left > 0;
        if (left > 0) msg.textContent = `Too many wrong codes. Try again in ${Math.ceil(left / 60000)} min, or close manually.`;
        return left > 0;
      };
      input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 4); msg.textContent = ''; });
      $('#manualOpen').onclick = manualView;
      $('#otpForm').addEventListener('submit', (e) => {
        e.preventDefault();
        if (paint()) return;
        const code = input.value;
        if (!LH.validOtp(code)) { msg.textContent = 'Enter the 4-digit code.'; input.focus(); return; }
        if (code === o.otp) {
          delete otpTry[id]; saveOtpTry();
          closeModal();
          setStatus(id, 'completed', '', 'otp');
          return;
        }
        const t = otpTry[id] || (otpTry[id] = { n: 0, until: 0 });
        t.n++;
        if (t.n >= OTP_MAX) { t.n = 0; t.until = Date.now() + OTP_LOCK_MS; }
        saveOtpTry();
        input.value = '';
        if (!paint()) msg.textContent = `That code is not correct. ${OTP_MAX - t.n} attempt${OTP_MAX - t.n === 1 ? '' : 's'} left.`;
        const card = $('#modalCard'); card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
      });
      if (!paint()) input.focus();
    };
    $('#modalCard').onclick = null;
    if (coded && !manualOnly) codeView(); else manualView();
    if (!coded) { const p = $('#modalCard p'); if (p) p.insertAdjacentHTML('afterbegin', '<b>This order has no delivery code.</b> '); }
  }

  function askReject(id) {
    const reasons = ['Item out of stock', 'Kitchen is too busy', 'Closing soon', 'Payment not received', 'Unable to fulfil this order'];
    openModal(`<h3>Reject order ${esc(id)}</h3><div class="reason-list">${reasons.map((r) => `<button data-reject="${esc(r)}">${esc(r)}</button>`).join('')}</div><button class="btn ghost" data-modal-close style="width:100%">Cancel</button>`);
    $('#modalCard').onclick = (e) => {
      const b = e.target.closest('[data-reject]');
      if (b) { closeModal(); setStatus(id, 'rejected', b.dataset.reject); }
    };
  }

  function printTicket(o) {
    if (!o) return;
    window.LHPrint.printKitchen(LH, o).then((r) => { if (r.note) toast(r.note, 'bad'); });
  }

  /* Thermal bill (58 or 80 mm, whichever this device is set to) for any order. */
  function printBill(o) {
    if (!o || statusOf(o.id) === 'rejected') return;
    window.LHPrint.printBill(LH, o, { biz: LH.getBiz(), paid: isPaid(o) }).then((r) => { if (r.note) toast(r.note, 'bad'); });
  }
  const isPaid = (o) => !!(meta[o.id] || {}).v || statusOf(o.id) === 'completed';
  const payTxt = (o, m) => (o.src === 'counter' ? `Counter · ${{ cash: 'Cash', upi: 'UPI', card: 'Card' }[o.pm] || 'Cash'}` : o.pay === 'upi' ? (m.v ? 'UPI paid' : 'UPI unverified') : o.svc === 'deliver' ? 'Cash on delivery' : 'Pay at counter');

  /* Full A4 invoice for any order that was not rejected (also the way to save it as a PDF). */
  function printInvoice(o) {
    if (!o || !window.LHMail || statusOf(o.id) === 'rejected') return;
    const area = $('#printArea');
    area.className = 'inv';
    area.innerHTML = window.LHMail.invoiceHtml(LH, o, { paid: isPaid(o), biz: LH.getBiz() });
    const prev = document.title;
    document.title = `Invoice ${o.bn || o.id}`;
    window.print();
    document.title = prev;
  }

  /* ---------- Delivery: rider location sharing and the live map ---------- */
  const isMobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || !!(navigator.userAgentData && navigator.userAgentData.mobile);
  const ride = { ids: new Set(store.get('rideIds', []).filter(LH.validId)), watch: null, wake: null, fix: null, sent: null, sentAt: 0, busy: false, err: '' };
  const saveRide = () => store.set('rideIds', [...ride.ids]);

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator && !ride.wake && !document.hidden) {
        ride.wake = await navigator.wakeLock.request('screen');
        ride.wake.addEventListener('release', () => { ride.wake = null; });
      }
    } catch (e) { /* the screen may sleep; sharing continues while the page is visible */ }
  }
  function stopWatch() {
    if (ride.watch !== null) { navigator.geolocation.clearWatch(ride.watch); ride.watch = null; }
    if (ride.wake) { ride.wake.release().catch(() => {}); ride.wake = null; }
    ride.fix = null; ride.sent = null; ride.sentAt = 0; ride.err = '';
  }
  function ensureWatch() {
    if (!ride.ids.size) { stopWatch(); return; }
    if (ride.watch !== null) return;
    if (!navigator.geolocation) { ride.err = 'This device cannot share its location.'; return; }
    ride.err = '';
    ride.watch = navigator.geolocation.watchPosition(onFix, onFixError, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
    keepAwake();
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && ride.ids.size) keepAwake(); });

  function onFix(pos) {
    const c = pos.coords;
    ride.err = '';
    ride.fix = { lat: c.latitude, lng: c.longitude, acc: Math.round(c.accuracy || 0), t: Date.now() };
    touch(true); // the console stays unlocked while a delivery is being tracked
    const since = Date.now() - ride.sentAt;
    const moved = ride.sent ? LH.distKm(ride.sent, ride.fix) * 1000 : Infinity;
    if (!ride.busy && ((moved >= 15 && since >= 8000) || since >= 30000)) sendFix();
    if ($('#tab-deliveries').classList.contains('on')) renderDeliveries();
    renderRide();
  }
  function onFixError(err) {
    if (err && err.code === 1) {
      ride.err = 'Location permission is blocked. Allow it in the browser settings so customers can follow the delivery.';
      if (ride.watch !== null) { navigator.geolocation.clearWatch(ride.watch); ride.watch = null; }
    } else ride.err = err && err.code === 3 ? 'GPS is slow to respond. Move to an open area.' : 'GPS signal unavailable right now.';
    renderRide();
  }
  async function sendFix() {
    const f = ride.fix;
    if (!f || !ride.ids.size || ride.busy) return;
    ride.busy = true;
    try {
      await LH.publishAdmin({ k: 'loc', ids: [...ride.ids], lat: f.lat, lng: f.lng, acc: f.acc });
      ride.sent = { lat: f.lat, lng: f.lng }; ride.sentAt = Date.now();
    } catch (e) { ride.err = 'Could not send the location. Retrying...'; }
    ride.busy = false;
    renderRide();
  }
  // Heartbeat: a rider standing still still counts as "live", but a lost GPS fix is not re-sent.
  function rideTick() {
    if (!ride.ids.size) return;
    if (ride.watch === null && !ride.err.startsWith('Location permission')) ensureWatch();
    if (ride.fix && Date.now() - ride.fix.t < 120000 && Date.now() - ride.sentAt >= 30000) sendFix();
    renderRide();
  }
  function startRide(id) {
    ride.ids.add(id); saveRide(); ensureWatch();
    if (ride.fix) sendFix();
    renderRide(); renderBoard();
  }
  function stopRide(id) {
    if (!ride.ids.delete(id)) return;
    saveRide(); ensureWatch(); renderRide(); renderBoard();
  }
  // Orders that are no longer "out for delivery" stop sharing automatically.
  function pruneRide() {
    let changed = false;
    [...ride.ids].forEach((id) => { const m = meta[id]; if (m && m.s && m.s !== 'out') { ride.ids.delete(id); changed = true; } });
    if (changed) { saveRide(); ensureWatch(); renderRide(); }
  }
  function renderRide() {
    const bar = $('#rideBar');
    if (!bar) return;
    const n = ride.ids.size;
    bar.hidden = !n;
    if (!n) return;
    const f = ride.fix;
    const sent = ride.sentAt ? `${Math.round((Date.now() - ride.sentAt) / 1000)} s ago` : 'not yet';
    const line = ride.err ? `<span class="ride-err">${esc(ride.err)}</span>` : f ? `GPS accuracy about ${f.acc} m · last sent ${sent}` : 'Waiting for GPS...';
    bar.innerHTML = `<div><b>📡 Sharing live location</b> for ${n} delivery order${n > 1 ? 's' : ''}<br><span class="muted">${line} · Keep this screen on and the console open.</span></div><button class="btn danger sm" data-ride-stop>Stop sharing</button>`;
  }

  function riderPos(id) {
    if (ride.ids.has(id) && ride.fix) return { lat: ride.fix.lat, lng: ride.fix.lng, lts: ride.fix.t, mine: true };
    const m = meta[id];
    return m && m.loc && statusOf(id) === 'out' ? { ...m.loc } : null;
  }

  /* ---------- Deliveries tab: every home delivery on one OpenStreetMap ---------- */
  const dv = { id: null, ctl: null, loading: null, dots: new Map(), moved: false };
  const dvOrders = () => [...orders.values()].filter((o) => o.svc === 'deliver');
  const dvOpen = (o) => !['completed', 'rejected'].includes(statusOf(o.id));

  function dvPick() {
    const cur = orders.get(dv.id);
    if (cur && cur.svc === 'deliver') return;
    const first = dvOrders().filter(dvOpen).sort((a, b) => a.ts - b.ts)[0];
    dv.id = first ? first.id : null; dv.moved = false;
  }
  function dvSelect(id) { dv.id = id; dv.moved = false; renderDeliveries(); }

  function dvListHTML() {
    const today = startOfToday();
    const act = dvOrders().filter(dvOpen).sort((a, b) => a.ts - b.ts);
    const done = dvOrders().filter((o) => !dvOpen(o) && o.ts >= today).sort((a, b) => b.ts - a.ts).slice(0, 15);
    const row = (o) => {
      const s = statusOf(o.id);
      return `<button type="button" class="dv-row ${o.id === dv.id ? 'on' : ''}" data-dv="${esc(o.id)}" style="--c:${STATUS[s].color}"><span class="dv-top"><b>${esc(o.id)}</b><span class="badge" style="background:${STATUS[s].color}">${esc(LH.statusLabel(o, s))}</span></span><span>${esc(o.n)} · ${fmt(o.total)}</span><small class="muted">${LH.fromShopKm(o.lat, o.lng).toFixed(1)} km · ${o.fee ? `${fmt(o.fee)} fee` : 'free'} · ${ago(o.ts)}</small><small class="muted">📍 ${esc(o.addr)}</small></button>`;
    };
    return `<h3>In progress <em>${act.length}</em></h3>${act.length ? act.map(row).join('') : '<p class="muted">No deliveries in progress.</p>'}${done.length ? `<h3>Finished today <em>${done.length}</em></h3>${done.map(row).join('')}` : ''}`;
  }

  /* How a finished delivery was closed: with the customer's code or by hand. */
  const closedChip = (o, s) => {
    const how = (meta[o.id] || {}).how;
    if (o.svc !== 'deliver' || s !== 'completed') return '';
    return how === 'otp' ? ' <span class="chip ok">🔐 Code verified</span>' : how === 'manual' ? ' <span class="chip warn">✋ Closed manually</span>' : '';
  };
  const codeChip = (o, s) => (o.svc === 'deliver' && !['completed', 'rejected'].includes(s)
    ? (LH.validOtp(o.otp) ? '<span class="chip ok" title="The customer has a delivery code">🔐 Code</span>' : '<span class="chip warn" title="No delivery code: close manually">No code</span>') : '');

  function dvInfoHTML(o) {
    if (!o) return '<p class="muted">Delivery orders appear here with the customer\'s location on the map.</p>';
    const s = statusOf(o.id), m = meta[o.id] || {}, p = riderPos(o.id);
    const km = LH.fromShopKm(o.lat, o.lng);
    const rk = p ? LH.distKm(p, o) : 0;
    const rider = p ? `🛵 ${p.mine ? 'Your location' : 'Rider'} updated ${ago(p.lts)} · ${rk.toFixed(1)} km from the customer · about ${LH.etaMin(rk)} min`
      : s === 'out' ? 'No rider location shared yet. Tap Share location on the rider\'s phone.' : s === 'completed' ? `Delivered${m.how === 'otp' ? ' (code verified).' : m.how === 'manual' ? ' (closed manually).' : '.'}` : s === 'rejected' ? 'Rejected.' : 'The rider\'s location appears once the order is out for delivery.';
    const pay = o.pay === 'upi' ? (m.v ? 'UPI paid' : 'UPI unverified') : 'Cash on delivery';
    const acts = actionsFor(o, s).map(([to, label, cls]) => `<button class="act ${cls}" data-act="${to}">${label}</button>`).join('');
    return `<div class="dv-head"><h3>${esc(o.id)} · ${esc(o.n)}</h3><span class="badge" style="background:${STATUS[s].color}">${esc(LH.statusLabel(o, s))}</span></div>
      <div class="dv-facts">
        <div><span class="muted">Phone</span><a href="tel:${esc(o.p)}">${esc(o.p)}</a></div>
        <div><span class="muted">Customer location</span>${esc(o.addr)}<div class="oc-links"><a href="${window.LHMap.osmUrl(o.lat, o.lng)}" target="_blank" rel="noopener noreferrer">🗺 OpenStreetMap</a><a href="${window.LHMap.navUrl(o.lat, o.lng)}" target="_blank" rel="noopener noreferrer">🧭 Navigate</a></div></div>
        <div><span class="muted">Distance and fee</span>${km.toFixed(1)} km from the cafe · ${o.fee ? fmt(o.fee) : 'free delivery'}</div>
        <div><span class="muted">Order</span>${o.it.map(([id, q]) => `${q}× ${esc(ITEMS.get(id).name)}`).join(', ')}${o.nt ? `<br>📝 ${esc(o.nt)}` : ''}</div>
        <div><span class="muted">Total and payment</span><b>${fmt(o.total)}</b> · ${pay}</div>
      </div>
      <div class="dv-rider">${rider}</div>
      <div class="acts">${acts}<button class="act sec" data-act="print" title="Print kitchen ticket">🖨</button>${s === 'rejected' ? '' : '<button class="act sec" data-act="invoice" title="Print invoice">🧾</button>'}</div>`;
  }

  function dvEnsureMap() {
    if (!dv.loading) {
      dv.loading = window.LHMap.create($('#dvMap'), { pan: true }).then((c) => { dv.ctl = c; c.map.on('dragstart', () => { dv.moved = true; }); return c; })
        .catch((e) => { dv.loading = null; $('#dvMap').innerHTML = '<p class="muted" style="padding:24px;text-align:center">The map could not load. Use the Navigate links instead.</p>'; throw e; });
    }
    return dv.loading;
  }

  async function dvDrawMap() {
    if (!$('#tab-deliveries').classList.contains('on')) return;
    let c;
    try { c = await dvEnsureMap(); } catch (e) { return; }
    c.invalidate();
    const L = window.L;
    const open = dvOrders().filter(dvOpen);
    const keep = new Set(open.map((o) => o.id));
    dv.dots.forEach((mk, id) => { if (!keep.has(id)) { mk.remove(); dv.dots.delete(id); } });
    open.forEach((o) => {
      let mk = dv.dots.get(o.id);
      if (!mk) {
        mk = L.circleMarker([o.lat, o.lng], { radius: 9, weight: 3, color: '#fff', fillOpacity: 0.95 }).addTo(c.map);
        mk.bindTooltip(esc(`${o.id} · ${o.n}`));
        mk.on('click', () => dvSelect(o.id));
        dv.dots.set(o.id, mk);
      }
      mk.setStyle({ fillColor: STATUS[statusOf(o.id)].color });
    });
    const o = orders.get(dv.id);
    if (o) {
      c.setDest(o.lat, o.lng);
      const p = riderPos(o.id);
      if (p) c.setRider(p.lat, p.lng); else c.clearRider();
    } else { c.clearDest(); c.clearRider(); }
    if (!dv.moved) c.fit();
  }

  function renderDeliveries() {
    dvPick();
    $('#dvList').innerHTML = dvListHTML();
    $('#dvInfo').innerHTML = dvInfoHTML(orders.get(dv.id));
    dvDrawMap();
  }

  function dvFitAll() {
    if (!dv.ctl) return;
    const pts = [[LH.SHOP.lat, LH.SHOP.lng], ...dvOrders().filter(dvOpen).map((o) => [o.lat, o.lng])];
    dv.moved = true;
    dv.ctl.map.fitBounds(window.L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
  }

  /* ---------- Board ---------- */
  const COLS = ['pending', 'accepted', 'cooking', 'ready', 'out', 'completed'];
  const COL_TITLE = { pending: 'New', accepted: 'Accepted', cooking: 'Cooking', ready: 'Ready', out: 'On the way', completed: 'Completed today' };
  const ago = (ts) => { const m = Math.max(0, Math.floor((LH.now() - ts) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`; };
  const ACTION = {
    pending: [['accepted', 'Accept', ''], ['reject', 'Reject', 'bad']],
    accepted: [['cooking', 'Start cooking', ''], ['reject', 'Reject', 'bad']],
    cooking: [['ready', 'Mark ready', '']],
    ready: [['completed', 'Complete', '']]
  };
  function actionsFor(o, s) {
    if (o.svc === 'deliver') {
      if (s === 'ready') return [['out', 'Out for delivery', '']];
      if (s === 'out') return [['completed', '🔐 Enter code', ''], ['manual', 'Close manually', 'sec'], ['ride', ride.ids.has(o.id) ? '⏹ Stop sharing' : '📡 Share location', 'sec']];
    }
    return ACTION[s] || [];
  }

  function cardHTML(o) {
    const s = statusOf(o.id);
    const m = meta[o.id] || {};
    const late = s === 'pending' && Date.now() - o.ts > 5 * 60000;
    const del = o.svc === 'deliver';
    const svcChip = o.svc === 'take' ? 'Takeaway' : del ? `🛵 Delivery · ${LH.fromShopKm(o.lat, o.lng).toFixed(1)} km · ${o.fee ? `${fmt(o.fee)} fee` : 'free'}` : `Dine-in${o.tbl ? ` · T${esc(o.tbl)}` : ''}`;
    const where = del ? `<div class="oc-addr">📍 ${esc(o.addr)}<div class="oc-links"><a href="${window.LHMap.osmUrl(o.lat, o.lng)}" target="_blank" rel="noopener noreferrer">🗺 Map</a><a href="${window.LHMap.navUrl(o.lat, o.lng)}" target="_blank" rel="noopener noreferrer">🧭 Navigate</a><button type="button" data-act="map">📍 Track</button></div>${s === 'out' ? `<small class="muted">${m.loc ? `Rider location updated ${ago(m.loc.lts)}` : 'No rider location shared yet'}</small>` : ''}</div>` : '';
    // Prep timer ring: how much of the kitchen's target time this order has used.
    const prepMs = Math.max(3, Number(((() => { try { return LH.getCfg().prep; } catch (e) { return 12; } })()) || 12)) * 60000;
    const ringP = Math.min(1, Math.max(0, (Date.now() - o.ts) / prepMs));
    const ringC = 2 * Math.PI * 9;
    const ring = `<svg class="oring" viewBox="0 0 24 24" aria-hidden="true"><circle class="oring-t" cx="12" cy="12" r="9"/><circle class="oring-b" cx="12" cy="12" r="9" stroke-dasharray="${ringC.toFixed(1)}" stroke-dashoffset="${(ringC * (1 - ringP)).toFixed(1)}"/></svg>`;
    return `<article class="ocard ${fresh.has(o.id) ? 'fresh' : ''}" draggable="${LH.nextFor(o, s).length ? 'true' : 'false'}" data-id="${esc(o.id)}" style="--c:${STATUS[s].color}">
      <div class="oc-top"><span class="oid">${esc(o.id)}</span>${ring}<span class="age ${late ? 'late' : ''}">${ago(o.ts)}</span></div>
      <div class="oc-cust"><b>${esc(o.n)}</b>${o.p ? `<a href="tel:${esc(o.p)}">${esc(o.p)}</a>` : ''}</div>
      <div class="chips"><span class="chip ${del ? 'del' : ''}">${svcChip}</span>
        <span class="chip ${o.pay === 'upi' ? (m.v || o.src === 'counter' ? 'ok' : 'warn') : ''}">${payTxt(o, m)}</span>${o.src === 'counter' ? `<span class="chip" title="Billed at the counter">🧾 ${esc(o.bn)}</span>` : ''}${o.em ? '<span class="chip ok" title="Customer gets email updates">✉ Email</span>' : ''}${codeChip(o, s)}${closedChip(o, s)}</div>
      ${where}
      <ul class="oc-items">${o.it.map(([id, q]) => `<li><b>${q}×</b>${esc(ITEMS.get(id).name)}</li>`).join('')}</ul>
      ${o.nt ? `<div class="note">📝 ${esc(o.nt)}</div>` : ''}
      <div class="oc-foot"><strong>${fmt(o.total)}</strong><div class="acts">${actionsFor(o, s).map(([to, label, cls]) => `<button class="act ${cls}" data-act="${to}">${label}</button>`).join('')}      <button class="act sec" data-act="print" title="Print kitchen ticket">🖨</button>${s === 'rejected' ? '' : '<button class="act sec" data-act="bill" title="Print thermal bill">Bill</button><button class="act sec" data-act="invoice" title="Print invoice">🧾</button>'}</div></div>
            ${o.pay === 'upi' && o.src !== 'counter' && !['rejected'].includes(s) ? `<button class="pay-btn" data-act="pay">${m.v ? 'Undo payment verified' : 'Mark payment verified'}</button>` : ''}
    </article>`;
  }

  const svcMatch = (f, o) => f === 'all' || (f === 'deliver' ? o.svc === 'deliver' : o.svc !== 'deliver');
  let boardSvc = 'all';
  const celebrated = new Set();
  function renderBoard() {
    LHM.flip($('#board'), '.ocard', (el) => el.dataset.id, paintBoard, { enter: false });
    // A new order drops onto the board with a gold sweep and a spark burst, once per order.
    $$('#board .ocard.fresh').forEach((c) => {
      const id = c.dataset.id;
      if (celebrated.has(id) || !c.offsetParent) return;
      celebrated.add(id);
      LHM.sequence('arrive', c, { pulse: $('#board .col[data-status="pending"] header em') });
    });
  }
  function paintBoard() {
    const today = startOfToday();
    const every = [...orders.values()].sort((a, b) => a.ts - b.ts);
    const all = every.filter((o) => svcMatch(boardSvc, o));
    // The "On the way" column only appears once delivery is on or has been used.
    const cols = COLS.filter((s) => s !== 'out' || (draft && draft.del) || every.some((o) => o.svc === 'deliver'));
    $('#board').innerHTML = cols.map((s) => {
      let list = all.filter((o) => statusOf(o.id) === s);
      if (s === 'completed') list = list.filter((o) => o.ts >= today).reverse().slice(0, 25);
      return `<section class="col" data-status="${s}" style="--c:${STATUS[s].color}"><header><i></i>${COL_TITLE[s]}<em>${list.length}</em></header>
        <div class="col-body">${list.length ? list.map(cardHTML).join('') : '<div class="col-empty">Nothing here</div>'}</div></section>`;
    }).join('');
  }

  function doAct(act, id) {
    if (act === 'reject') askReject(id);
    else if (act === 'print') printTicket(orders.get(id));
    else if (act === 'invoice') printInvoice(orders.get(id));
    else if (act === 'bill') printBill(orders.get(id));
    else if (act === 'pay') togglePay(id);
    else if (act === 'map') { dv.id = id; dv.moved = false; showTab('deliveries'); }
    else if (act === 'manual') askDeliveryClose(id, true);
    else if (act === 'ride') { if (ride.ids.has(id)) stopRide(id); else startRide(id); }
    else setStatus(id, act);
  }
  $('#board').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (btn) doAct(btn.dataset.act, btn.closest('.ocard').dataset.id);
  });
  $('#board').addEventListener('dragstart', (e) => {
    const c = e.target.closest('.ocard');
    if (!c) return;
    e.dataTransfer.setData('text/plain', c.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
    c.classList.add('dragging');
  });
  $('#board').addEventListener('dragend', (e) => { const c = e.target.closest('.ocard'); if (c) c.classList.remove('dragging'); $$('.col.over').forEach((x) => x.classList.remove('over')); });
  $('#board').addEventListener('dragover', (e) => { const col = e.target.closest('.col'); if (col) { e.preventDefault(); $$('.col.over').forEach((x) => x.classList.remove('over')); col.classList.add('over'); } });
  $('#board').addEventListener('drop', (e) => {
    const col = e.target.closest('.col');
    if (!col) return;
    e.preventDefault();
    const id = e.dataTransfer.getData('text/plain');
    if (orders.has(id)) {
      if (LH.nextFor(orders.get(id), statusOf(id)).includes(col.dataset.status)) setStatus(id, col.dataset.status);
      else toast('Move orders forward one step at a time.', 'bad');
    }
    renderBoard();
    // The dropped card settles into its new column with a spring pop and a tap.
    if (orders.has(id) && col.dataset.status === statusOf(id)) requestAnimationFrame(() => {
      const card = $(`#board .ocard[data-id="${CSS.escape(id)}"]`);
      if (card) { LHM.pop(card, 1.06); LHM.haptic([8, 26, 12]); }
    });
  });

  /* ---------- KPIs and analytics ---------- */
  // Seven-day series behind each KPI sparkline (one read of the live order map).
  function last7(pick) {
    const day = 86400000, start = startOfToday() - 6 * day;
    const out = new Array(7).fill(0);
    orders.forEach((o, id) => {
      if (o.ts < start || statusOf(id) === 'rejected') return;
      const i = Math.floor((o.ts - start) / day);
      if (i >= 0 && i < 7) out[i] += pick(o);
    });
    return out;
  }
  function spark(series, color) {
    const max = Math.max(1, ...series);
    const w = 72, h = 26, step = w / Math.max(1, series.length - 1);
    const pts = series.map((v, i) => [i * step, h - (v / max) * (h - 5) - 2.5]);
    const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${line} L${w} ${h} L0 ${h} Z" fill="${color}" opacity=".15"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" pathLength="100"/></svg>`;
  }
  const kpi = (label, value, sub, color, series) => `<div class="kpi" style="--c:${color}"><span>${label}</span><b>${value}</b><small>${sub}</small>${series ? spark(series, color) : ''}</div>`;

  function renderKpis() {
    const today = startOfToday();
    const all = [...orders.values()];
    const t = all.filter((o) => o.ts >= today && statusOf(o.id) !== 'rejected');
    const count = (s) => all.filter((o) => statusOf(o.id) === s).length;
    const dToday = t.filter((o) => o.svc === 'deliver');
    const dOpen = all.filter((o) => o.svc === 'deliver' && dvOpen(o)).length;
    const prev = $$('#kpis .kpi b').map((b) => b.textContent);
    const prevN = $('#navCount').textContent;
    $('#kpis').innerHTML = [
      kpi('New', count('pending'), 'awaiting action', '#fbbf24'),
      kpi('In kitchen', count('accepted') + count('cooking'), 'accepted + cooking', '#fb923c'),
      kpi('Ready', count('ready'), 'waiting for pickup', '#34d399'),
      kpi('Orders today', t.length, 'excluding rejected', '#60a5fa', last7(() => 1)),
      kpi('Deliveries today', dToday.length, `${dOpen} in progress · ${fmt(dToday.reduce((s, o) => s + (o.fee || 0), 0))} fees`, '#8b5cf6'),
      kpi('Sales today', fmt(money(t)), `avg ${fmt(t.length ? Math.round(money(t) / t.length) : 0)}`, '#a78bfa', last7((o) => Number(o.total) || 0))
    ].join('');
    if (prev.length) $$('#kpis .kpi b').forEach((b, i) => {
      const next = b.textContent;
      if (next === prev[i]) return;
      b.textContent = prev[i]; // start from the value the eye already saw
      LHM.num(b, next);
    });
    const n = count('pending');
    const nc = $('#navCount'); nc.hidden = !n; nc.textContent = n;
    if (n && String(n) !== prevN) LHM.pop(nc, 1.5);
    const nd = $('#navDel'); nd.hidden = !dOpen; nd.textContent = dOpen;
  }

  function rank(rows, fmtVal) {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return rows.length ? `<div class="rank">${rows.map(([l, v]) => `<div class="rank-row"><span>${esc(l)}</span><b>${fmtVal(v)}</b><div class="meter"><i style="width:${(v / max * 100).toFixed(1)}%"></i></div></div>`).join('')}</div>` : '<p class="muted">No data yet.</p>';
  }

  let anSvc = 'all';
  const barChart = (hours) => { const hm = Math.max(1, ...hours); return hours.map((n, h) => `<div class="bar-col"><div style="height:${(n / hm * 100).toFixed(1)}%">${n ? `<em>${n}</em>` : ''}</div><span>${h % 3 === 0 ? `${h}h` : ''}</span></div>`).join(''); };

  function renderDeliveryAnalytics() {
    const everyone = [...orders.values()];
    const D = LH.deliveryStats(everyone.map((o) => ({ o, s: statusOf(o.id) })));
    const valid = everyone.filter((o) => statusOf(o.id) !== 'rejected');
    const total = money(valid);
    $('#dKpis').innerHTML = [
      kpi('Delivery orders', D.n, `${D.completed} delivered${D.rejected ? ` · ${D.rejected} rejected` : ''}`, '#8b5cf6'),
      kpi('Delivery revenue', fmt(D.sales), total ? `${Math.round(D.sales / total * 100)}% of all sales` : '–', '#34d399'),
      kpi('Delivery fees', fmt(D.fees), `items ${fmt(D.food)}`, '#fb923c'),
      kpi('Avg ticket', fmt(D.avg), `${D.avgKm.toFixed(1)} km on average`, '#a78bfa'),
      kpi('In progress', D.active.length, `${D.upi} UPI · ${D.cod} cash on delivery`, '#60a5fa')
    ].join('');
    const B = D.bands;
    const names = [`Free, up to ${LH.FREE_KM} km`, `${LH.FREE_KM} to ${LH.MID_KM} km (${fmt(LH.RATE_MID)}/km)`, `${LH.MID_KM} to ${LH.DELIVERY_KM} km (${fmt(LH.RATE_FAR)}/km)`];
    $('#dBands').innerHTML = rank([[names[0], B.free.n], [names[1], B.mid.n], [names[2], B.far.n]], (v) => `${v} order${v === 1 ? '' : 's'}`);
    $('#dFees').innerHTML = rank([[names[0], B.free.fees], [names[1], B.mid.fees], [names[2], B.far.fees]], fmt);
    $('#dSplit').innerHTML = rank([['Delivery: items', D.food], ['Delivery: fees', D.fees], ['Dine-in & takeaway', total - D.sales]], fmt);
    const hours = Array(24).fill(0);
    valid.filter((o) => o.svc === 'deliver').forEach((o) => { hours[new Date(o.ts).getHours()]++; });
    $('#dHours').innerHTML = barChart(hours);
  }

  function renderAnalytics() {
    const all = [...orders.values()].filter((o) => svcMatch(anSvc, o));
    const valid = all.filter((o) => statusOf(o.id) !== 'rejected');
    const revenue = money(valid);
    const phones = {}; valid.forEach((o) => { const k = o.p.replace(/\D/g, '').slice(-10); phones[k] = (phones[k] || 0) + 1; });
    const customers = Object.keys(phones).length;
    const repeat = Object.values(phones).filter((n) => n > 1).length;
    const done = all.filter((o) => statusOf(o.id) === 'completed').length;
    $('#aKpis').innerHTML = [
      kpi('Orders', all.length, 'stored on this device', '#60a5fa'),
      kpi('Revenue', fmt(revenue), anSvc === 'instore' ? 'dine-in and takeaway' : `excluding rejected${valid.some((o) => o.fee) ? `, incl. ${fmt(valid.reduce((s, o) => s + (o.fee || 0), 0))} delivery fees` : ''}`, '#34d399'),
      kpi('Avg ticket', fmt(valid.length ? Math.round(revenue / valid.length) : 0), 'per order', '#a78bfa'),
      kpi('Completion', all.length ? `${Math.round(done / all.length * 100)}%` : '–', `${done} completed`, '#fb923c'),
      kpi('Customers', customers, `${repeat} repeat`, '#f472b6')
    ].join('');

    const hours = Array(24).fill(0);
    valid.forEach((o) => { hours[new Date(o.ts).getHours()]++; });
    $('#hourChart').innerHTML = barChart(hours);

    const qty = {}; const cat = {};
    valid.forEach((o) => o.it.forEach(([id, q]) => { const it = ITEMS.get(id); qty[it.name] = (qty[it.name] || 0) + q; const c = (MENU.find((x) => x.id === it.cat) || { name: 'Retired items' }).name; cat[c] = (cat[c] || 0) + LH.unit(o, id) * q; }));
    $('#topItems').innerHTML = rank(Object.entries(qty).sort((a, b) => b[1] - a[1]).slice(0, 8), (v) => `${v}×`);
    $('#catSplit').innerHTML = rank(Object.entries(cat).sort((a, b) => b[1] - a[1]).slice(0, 8), fmt);
    const mix = {}; all.forEach((o) => { const l = LH.statusLabel(o, statusOf(o.id), (meta[o.id] || {}).r); mix[l] = (mix[l] || 0) + 1; });
    $('#statusMix').innerHTML = rank(Object.entries(mix).sort((a, b) => b[1] - a[1]), (v) => v);
    const sv = { 'Dine-in': 0, Takeaway: 0, Delivery: 0, 'UPI': 0, 'Cash / counter': 0 };
    all.forEach((o) => { sv[o.svc === 'take' ? 'Takeaway' : o.svc === 'deliver' ? 'Delivery' : 'Dine-in']++; sv[o.pay === 'upi' ? 'UPI' : 'Cash / counter']++; });
    $('#svcMix').innerHTML = rank(Object.entries(sv), (v) => v);
    renderDeliveryAnalytics();
  }

  /* ---------- History ---------- */
  function renderHistory() {
    const q = $('#histSearch').value.trim().toLowerCase();
    const st = $('#histStatus').value;
    const sv = $('#histSvc').value;
    const rows = [...orders.values()].sort((a, b) => b.ts - a.ts)
      .filter((o) => (!st || statusOf(o.id) === st) && (!sv || o.svc === sv) && (!q || `${o.id} ${o.bn || ''} ${o.n} ${o.p} ${o.em} ${o.addr || ''}`.toLowerCase().includes(q))).slice(0, 300);
    $('#histBody').innerHTML = rows.length ? rows.map((o) => {
      const s = statusOf(o.id); const m = meta[o.id] || {};
      return `<tr><td class="oid">${esc(o.bn || o.id)}${s === 'rejected' ? '' : `<br><button class="btn ghost sm" data-inv="${esc(o.id)}" title="Print invoice">🧾 Invoice</button><button class="btn ghost sm" data-bill="${esc(o.id)}" title="Print thermal bill">Bill</button><button class="btn ghost sm" data-dl="${esc(o.id)}" title="Download invoice file">⬇</button>`}</td><td>${new Date(o.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
        <td>${esc(o.n)}<br><span class="muted">${esc(o.p)}${o.em ? ` · ${esc(o.em)}` : ''}</span>${o.svc === 'deliver' ? `<br><span class="muted">🛵 ${esc(o.addr)}</span>` : ''}</td>
        <td>${o.it.map(([id, n]) => `${n}× ${esc(ITEMS.get(id).name)}`).join(', ')}${o.nt ? `<br><span class="muted">📝 ${esc(o.nt)}</span>` : ''}</td>
        <td><b>${fmt(o.total)}</b>${o.svc === 'deliver' ? `<br><span class="muted">incl. ${o.fee ? fmt(o.fee) : 'free'} delivery · ${LH.fromShopKm(o.lat, o.lng).toFixed(1)} km</span>` : ''}${o.disc ? `<br><span class="muted">discount ${fmt(o.disc)}${o.cp ? ` · ${esc(o.cp)}` : ''}</span>` : ''}</td><td>${o.src === 'counter' ? payTxt(o, m) : o.pay === 'upi' ? (m.v ? 'UPI · verified' : 'UPI · pending') : o.svc === 'deliver' ? 'Cash on delivery' : 'Counter'}</td>
        <td><div class="st-wrap"><span class="badge" style="background:${STATUS[s].color}">${esc(LH.statusLabel(o, s, m.r))}</span>${closedChip(o, s)}</div>${m.r ? `<div class="st-reason muted">${esc(m.r)}</div>` : ''}</td></tr>`;
    }).join('') : '<tr><td colspan="7" class="muted" style="padding:30px;text-align:center">No orders found.</td></tr>';
  }

  const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  function exportCsv() {
    const head = ['Order', 'Time', 'Name', 'Phone', 'Email', 'Service', 'Table', 'Items', 'Total', 'Payment', 'Payment verified', 'Status', 'Note', 'Address', 'Latitude', 'Longitude', 'Delivery fee',     'Delivery closed by', 'Bill no', 'Payment mode', 'Discount', 'GST rate', 'Coupon'];
        const rows = [...orders.values()].sort((a, b) => a.ts - b.ts).map((o) => [o.id, new Date(o.ts).toISOString(), o.n, o.p, o.em, o.svc, o.tbl, o.it.map(([id, q]) => `${q}x ${ITEMS.get(id).name}`).join('; '), o.total, o.pay, (meta[o.id] || {}).v ? 'yes' : 'no', statusOf(o.id), o.nt, o.addr || '', o.lat ?? '', o.lng ?? '', o.fee ?? '', o.svc === 'deliver' && statusOf(o.id) === 'completed' ? ((meta[o.id] || {}).how === 'otp' ? 'code' : (meta[o.id] || {}).how === 'manual' ? 'manual' : 'unknown') : '', o.bn || '', o.pm || '', o.disc ?? '', o.gr ? `${o.gr}${o.gx ? ' extra' : ' incl'}` : '', o.cp || '']);
    const blob = new Blob([[head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `ogbox-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  /* ---------- Customer feedback ---------- */
  const starStr = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
  const SVC_LABEL = { dine: 'Dine-in', take: 'Takeaway', deliver: 'Delivery' };
  const avgOf = (arr) => (arr.length ? arr.reduce((s, n) => s + n, 0) / arr.length : 0);

  function markFbSeen() {
    const top = Math.max(0, ...[...feedback.values()].map((f) => f.ts));
    if (top > fbSeen) { fbSeen = top; store.set('fbSeen', fbSeen); }
  }

  function renderFbBadge() {
    const n = [...feedback.values()].filter((f) => f.ts > fbSeen).length;
    const el = $('#navFb');
    el.hidden = !n; el.textContent = n;
  }

  function renderFbState() {
    const el = $('#fbState');
    if (!el) return;
    el.hidden = !fbErr;
    el.textContent = fbErr === 'permission-denied' ? 'Feedback is not available yet. Publish the updated Firestore rules (firestore.rules) in the Firebase Console, then reload this page.' : fbErr ? 'Reconnecting to customer feedback...' : '';
  }

  function renderFeedback() {
    const all = [...feedback.values()].sort((a, b) => b.ts - a.ts);
    const items = {};
    all.forEach((f) => f.ir.forEach(([id, n]) => { (items[id] || (items[id] = [])).push(n); }));
    const itemRatings = Object.values(items).flat();
    const svcAvg = avgOf(all.map((f) => f.sr));
    $('#fbKpis').innerHTML = [
      kpi('Service rating', all.length ? `${svcAvg.toFixed(1)} ★` : '–', `${all.length} response${all.length === 1 ? '' : 's'}`, '#fbbf24'),
      kpi('Product rating', itemRatings.length ? `${avgOf(itemRatings).toFixed(1)} ★` : '–', `${itemRatings.length} product rating${itemRatings.length === 1 ? '' : 's'}`, '#fb923c'),
      kpi('Comments', all.filter((f) => f.c).length, 'written by customers', '#60a5fa'),
      kpi('Needs attention', all.filter((f) => f.sr <= 2).length, 'service rated 1 or 2 stars', '#f87171'),
      kpi('New', all.filter((f) => f.ts > fbNewSince).length, 'since you last looked', '#34d399')
    ].join('');
    $('#fbDist').innerHTML = rank([5, 4, 3, 2, 1].map((s) => [`${s} star${s > 1 ? 's' : ''}`, all.filter((f) => f.sr === s).length]), (v) => v);
    const rows = Object.entries(items).map(([id, a]) => [id, avgOf(a), a.length]).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
    $('#fbItems').innerHTML = rows.length ? `<div class="rank fb-rank">${rows.map(([id, avg, n]) => { const it = ITEMS.get(id); return `<div class="rank-row"><span>${it ? it.icon : '🍽️'} ${esc(it ? it.name : id)}</span><b>${avg.toFixed(1)} ★ <small class="muted">(${n})</small></b><div class="meter"><i style="width:${(avg / 5 * 100).toFixed(1)}%"></i></div></div>`; }).join('')}</div>` : '<p class="muted">No product ratings yet.</p>';

    const q = $('#fbSearch').value.trim().toLowerCase();
    const rt = $('#fbRating').value, sv = $('#fbSvc').value, only = $('#fbShow').value === 'comments';
    const shown = all.filter((f) => (!rt || (rt === 'low' ? f.sr <= 2 : f.sr === Number(rt))) && (!sv || f.svc === sv) && (!only || f.c)
      && (!q || `${f.id} ${f.n} ${f.c} ${(orders.get(f.id) || {}).p || ''}`.toLowerCase().includes(q)));
    $('#fbCount').textContent = all.length ? `${shown.length} of ${all.length}` : '';
    $('#fbList').innerHTML = shown.length ? shown.slice(0, 200).map((f) => {
      const o = orders.get(f.id);
      return `<article class="fbcard ${f.sr <= 2 ? 'low' : ''}">
        <div class="fb-top"><span class="oid">${esc(f.id)}</span><span class="fb-stars" role="img" aria-label="Service rating ${f.sr} out of 5">${starStr(f.sr)}</span>${f.ts > fbNewSince ? '<span class="chip ok">New</span>' : ''}<span class="muted fb-date">${new Date(f.ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div>
        <div class="fb-who"><b>${esc(f.n)}</b><span class="chip">${SVC_LABEL[f.svc]}</span>${o ? `<a href="tel:${esc(o.p)}">${esc(o.p)}</a>` : ''}</div>
        ${f.c ? `<p class="fb-text">“${esc(f.c)}”</p>` : ''}
        ${f.ir.length ? `<div class="fb-items">${f.ir.map(([id, n]) => { const it = ITEMS.get(id); return `<span class="fb-chip ${n <= 2 ? 'low' : ''}" title="${n} out of 5">${it ? it.icon : '🍽️'} ${esc(it ? it.name : id)} <b>${n}★</b></span>`; }).join('')}</div>` : ''}
      </article>`;
    }).join('') : `<p class="muted" style="padding:24px;text-align:center">${all.length ? 'No feedback matches these filters.' : 'No feedback yet. Customers can rate a completed order from My orders on the storefront.'}</p>`;
    renderFbState();
  }

  /* ---------- Event bookings ---------- */
  const EVS = LH.EVENT_STATUS;
  const evDay = (s) => LH.parseDateKey(s).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const evOn = () => LH.getEvCfg().on;
  const todayKey = () => LH.dateKey(new Date());
  const evPast = (e) => e.d < todayKey();

  // Confirmed bookings from today on: the time slots customers are told are taken.
  function evBusy() {
    const busy = {};
    evk.forEach((e) => {
      if (evStatusOf(e.id) !== 'confirmed' || evPast(e)) return;
      (busy[e.d] || (busy[e.d] = [])).push(LH.slotStr(e.st, e.st + 60 * e.h));
    });
    return busy;
  }
  const publishEvCfg = (on) => LH.publishAdmin({ k: 'evcfg', on, busy: evBusy() });
  const evConflict = (e) => [...evk.values()].find((x) => x.id !== e.id && x.d === e.d && evStatusOf(x.id) === 'confirmed' && e.st < x.st + 60 * x.h && x.st < e.st + 60 * e.h);

  function renderEvBadge() {
    const n = [...evk.values()].filter((e) => evStatusOf(e.id) === 'pending').length;
    const el = $('#navEv');
    el.hidden = !n; el.textContent = n;
  }

  function renderEvState() {
    const el = $('#evState');
    if (!el) return;
    el.hidden = !evErr;
    el.textContent = evErr === 'permission-denied' ? 'Event bookings are not available yet. Publish the updated Firestore rules (firestore.rules) in the Firebase Console, then reload this page.' : evErr ? 'Reconnecting to event bookings...' : '';
  }

  function renderEvents() {
    const on = evOn();
    $('#evToggle').checked = on;
    $('#evLbl').textContent = on ? 'On' : 'Off';
    const all = [...evk.values()];
    const month = todayKey().slice(0, 7);
    const earned = all.filter((e) => e.d.startsWith(month) && ['confirmed', 'completed'].includes(evStatusOf(e.id))).reduce((s, e) => s + e.total, 0);
    $('#evKpis').innerHTML = [
      kpi('Awaiting you', all.filter((e) => evStatusOf(e.id) === 'pending').length, 'requests to confirm or decline', '#f59e0b'),
      kpi('Upcoming', all.filter((e) => evStatusOf(e.id) === 'confirmed' && !evPast(e)).length, 'confirmed bookings', '#22c55e'),
      kpi('This month', fmt(earned), 'confirmed and completed events', '#60a5fa'),
      kpi('All bookings', all.length, 'received so far', '#a78bfa')
    ].join('');
    const q = $('#evSearch').value.trim().toLowerCase();
    const f = $('#evFilter').value;
    const open = (e) => ['pending', 'confirmed'].includes(evStatusOf(e.id));
    const shown = all.filter((e) => (f === 'all' || (f === 'active' ? open(e) : !open(e)))
      && (!q || `${e.id} ${e.n} ${e.p} ${LH.EVENT_TYPE.get(e.ty).label}`.toLowerCase().includes(q)))
      .sort((a, b) => (f === 'active' ? 1 : -1) * ((a.d + String(a.st).padStart(4, '0')) < (b.d + String(b.st).padStart(4, '0')) ? -1 : 1));
    $('#evList').innerHTML = shown.length ? shown.slice(0, 200).map((e) => {
      const s = evStatusOf(e.id), st = EVS[s], t = LH.EVENT_TYPE.get(e.ty), m = evMeta[e.id] || {};
      const clash = s === 'pending' ? evConflict(e) : null;
      const btn = (act, label, cls) => `<button class="act ${cls}" data-evact="${act}" data-evid="${esc(e.id)}">${label}</button>`;
      const acts = s === 'pending' ? btn('confirmed', 'Confirm', '') + btn('move', 'Reschedule', '') + btn('declined', 'Decline', 'bad')
        : s === 'confirmed' ? btn('completed', 'Mark completed', '') + btn('move', 'Reschedule', '') + btn('cancelled', 'Cancel booking', 'bad') : '';
      return `<article class="fbcard evcard" data-ev="${esc(e.id)}">
        <div class="fb-top"><span class="oid">${esc(e.id)}</span><span class="badge" style="background:${st.color}">${esc(st.label)}</span>${s === 'confirmed' && evPast(e) ? '<span class="chip warn">Past date</span>' : ''}${clash ? `<span class="chip warn">Overlaps ${esc(clash.id)}</span>` : ''}${m.mv && m.mv.od ? `<span class="chip warn" data-moved>Rescheduled · was ${esc(evDay(m.mv.od))}, ${esc(LH.eventRange(m.mv.os, m.mv.oh))}</span>` : ''}<span class="muted fb-date">requested ${ago(e.ts)}</span></div>
        <div class="fb-who"><b>${t.icon} ${esc(t.label)}</b><span class="chip">${e.g} guest${e.g === 1 ? '' : 's'}</span></div>
        <p class="ev-when">📅 ${esc(evDay(e.d))} · ${esc(LH.eventRange(e.st, e.h))} <span class="muted">(${e.h} hour${e.h === 1 ? '' : 's'})</span></p>
        <div class="fb-who"><b>${esc(e.n)}</b><a href="tel:${esc(e.p)}">${esc(e.p)}</a></div>
        ${e.nt ? `<p class="fb-text">“${esc(e.nt)}”</p>` : ''}
        <p class="ev-price">${fmt(LH.EVENT.RATE)} × ${e.h} h + ${fmt(LH.EVENT.CLEAN)} cleaning${e.dec ? ` + ${fmt(LH.EVENT.DECOR)} decoration` : ''} = <b>${fmt(e.total)}</b> <span class="muted">(pay at the cafe)</span></p>
        ${m.r && (s === 'declined' || s === 'cancelled') ? `<p class="muted">Reason: ${esc(m.r)}</p>` : ''}
        ${acts ? `<div class="acts">${acts}</div>` : ''}
      </article>`;
    }).join('') : `<p class="muted" style="padding:24px;text-align:center">${all.length ? 'No bookings match these filters.' : 'No event bookings yet. Turn bookings on above and customers can request the cafe from the storefront.'}</p>`;
    renderEvState();
  }

  /* ---------- Perks: parking tokens and kids play-area tokens ---------- */
  const PKS = LH.PARK_STATUS, KDS = LH.KIDS_STATUS;
  const tkDay = (ts) => new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const parkOn = () => LH.getPerksCfg().park;
  const kidsOn = () => LH.getPerksCfg().kids;
  function renderTkState() {
    const el = $('#tkState');
    if (!el) return;
    el.hidden = !tkErr;
    el.textContent = tkErr === 'permission-denied' ? 'Perks are not available yet. Publish the updated Firestore rules (firestore.rules) in the Firebase Console, then reload this page.' : tkErr ? 'Reconnecting to perks...' : '';
  }
  function renderTkBadge() {
    const el = $('#navKd');
    if (!el) return;
    const n = [...kidk.values()].filter((k) => kdStatusOf(k.id) === 'pending').length;
    el.hidden = !n; el.textContent = n;
  }
  // How long the children played: live while playing, the total once the session has ended.
  function kdTime(k) {
    const m = kdMeta[k.id] || {};
    const s = kdStatusOf(k.id);
    if (s === 'playing' && m.ps) return `Playing since ${tkDay(m.ps)} · ${LH.durStr(LH.playMs(m))} so far`;
    if (s === 'done' && m.ps) return `Played ${LH.durStr(LH.playMs(m))}${m.pe ? ` (${tkDay(m.ps)} - ${tkDay(m.pe)})` : ''}`;
    return '';
  }

  function renderPerks() {
    if (!$('#tkKpis')) return;
    $('#parkToggle').checked = parkOn();
    $('#parkLbl').textContent = parkOn() ? 'On' : 'Off';
    $('#kidsToggle').checked = kidsOn();
    $('#kidsLbl').textContent = kidsOn() ? 'On' : 'Off';
    const parks = [...parkk.values()];
    const kids = [...kidk.values()];
    const day = todayKey();
    $('#tkKpis').innerHTML = [
      kpi('Parked now', parks.filter((p) => pkStatusOf(p.id) === 'active').length, 'cars in the free parking', '#22c55e'),
      kpi('Awaiting approval', kids.filter((k) => kdStatusOf(k.id) === 'pending').length, 'play-area requests', '#f59e0b'),
      kpi('Playing now', kids.filter((k) => kdStatusOf(k.id) === 'playing').length, 'children in the play area', '#3b82f6'),
      kpi('Requests today', kids.filter((k) => LH.dateKey(new Date(k.ts)) === day).length, 'play-area tokens', '#a78bfa')
    ].join('');
    $('#parkList').innerHTML = parks.length ? parks.sort((a, b) => b.ts - a.ts).slice(0, 200).map((p) => {
      const s = pkStatusOf(p.id), st = PKS[s] || PKS.active;
      return `<article class="fbcard" data-tk="${esc(p.id)}">
        <div class="fb-top"><span class="oid">${esc(p.id)}</span><span class="badge" style="background:${st.color}">${esc(st.label)}</span><span class="muted fb-date">since ${esc(tkDay(p.ts))}</span></div>
        <div class="fb-who"><b>${esc(p.n)}</b><a href="tel:${esc(p.p)}">${esc(p.p)}</a>${p.veh ? `<span class="chip">${esc(p.veh)}</span>` : ''}</div>
        <div class="acts"><button class="act" data-pkact="${s === 'active' ? 'out' : 'active'}" data-pkid="${esc(p.id)}">${s === 'active' ? 'Mark car out' : 'Re-open token'}</button></div>
      </article>`;
    }).join('') : `<p class="muted" style="padding:24px;text-align:center">No parking tokens yet. Turn parking tokens on above and customers can get one from the storefront.</p>`;
    $('#kdList').innerHTML = kids.length ? kids.sort((a, b) => b.ts - a.ts).slice(0, 200).map((k) => {
      const s = kdStatusOf(k.id), st = KDS[s], m = kdMeta[k.id] || {};
      const btn = (act, label, cls) => `<button class="act ${cls}" data-kdact="${act}" data-kdid="${esc(k.id)}">${label}</button>`;
      const acts = s === 'pending' ? btn('approved', 'Approve', '') + btn('declined', 'Decline', 'bad')
        : s === 'approved' ? btn('playing', 'Start play', '') + btn('cancelled', 'Cancel token', 'bad')
          : s === 'playing' ? btn('done', 'End play', '') : '';
      const t = kdTime(k);
      return `<article class="fbcard" data-tk="${esc(k.id)}">
        <div class="fb-top"><span class="oid">${esc(k.id)}</span><span class="badge" style="background:${st.color}">${esc(st.label)}</span><span class="muted fb-date">requested ${esc(tkDay(k.ts))}</span></div>
        <div class="fb-who"><b>${esc(k.n)}</b><a href="tel:${esc(k.p)}">${esc(k.p)}</a><span class="chip">${k.g} child${k.g === 1 ? '' : 'ren'}</span></div>
        ${k.nt ? `<p class="fb-text">“${esc(k.nt)}”</p>` : ''}
        ${t ? `<p class="ev-when">⏱ ${esc(t)}</p>` : ''}
        ${m.r && (s === 'declined' || s === 'cancelled') ? `<p class="muted">Reason: ${esc(m.r)}</p>` : ''}
        ${acts ? `<div class="acts">${acts}</div>` : ''}
      </article>`;
    }).join('') : `<p class="muted" style="padding:24px;text-align:center">No play-area requests yet. Turn the kids play area on above and parents can request a token from the storefront.</p>`;
    renderTkState();
  }

  async function setPkStatus(id, s) {
    const p = parkk.get(id);
    if (!p || !LH.PARK_NEXT[pkStatusOf(id)].includes(s)) return;
    if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); return; }
    const prev = pkMeta[id];
    pkMeta[id] = { s, sts: Date.now() };
    saveTkMeta(); renderPerks();
    try { await LH.publishAdmin({ k: 'pkst', id, s }); toast(`${id}: ${PKS[s].label}`, 'ok'); }
    catch (err) {
      if (prev) pkMeta[id] = prev; else delete pkMeta[id];
      saveTkMeta(); renderPerks();
      toast('Could not update the parking token.', 'bad');
    }
  }

  async function setKdStatus(id, s, reason = '') {
    const k = kidk.get(id);
    if (!k || !LH.KIDS_NEXT[kdStatusOf(id)].includes(s)) return;
    if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); return; }
    const prev = kdMeta[id];
    kdMeta[id] = { ...(prev || {}), s, r: reason, sts: Date.now(), ...(s === 'playing' ? { ps: Date.now() } : {}), ...(s === 'done' ? { pe: Date.now() } : {}) };
    saveTkMeta(); renderPerks(); renderTkBadge();
    try { await LH.publishAdmin({ k: 'kdst', id, s, r: reason }); toast(`${id}: ${KDS[s].short}`, 'ok'); }
    catch (err) {
      if (prev) kdMeta[id] = prev; else delete kdMeta[id];
      saveTkMeta(); renderPerks(); renderTkBadge();
      toast('Could not update the play-area token.', 'bad');
    }
  }

  function askKdReason(id, s) {
    const reasons = s === 'declined' ? ['The play area is full', 'We are closing soon', 'Unable to take more children right now'] : ['Cancelled at the customer\'s request', 'The play area is closed today', 'The token was no longer needed'];
    openModal(`<h3>${s === 'declined' ? 'Decline' : 'Cancel'} play-area token ${esc(id)}</h3><div class="reason-list">${reasons.map((r) => `<button data-kdreason="${esc(r)}">${esc(r)}</button>`).join('')}</div><button class="btn ghost" data-modal-close style="width:100%">Back</button>`);
    $('#modalCard').onclick = (ev) => {
      const b = ev.target.closest('[data-kdreason]');
      if (b) { closeModal(); setKdStatus(id, s, b.dataset.kdreason); }
    };
  }

  async function setEvStatus(id, s, reason = '') {
    const e = evk.get(id);
    if (!e || !LH.EVENT_NEXT[evStatusOf(id)].includes(s)) return;
    if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); return; }
    if (s === 'confirmed') {
      const c = evConflict(e);
      if (c) { toast(`Overlaps confirmed booking ${c.id} (${evDay(c.d)}, ${LH.eventRange(c.st, c.h)}). Decline or move one of them first.`, 'bad'); return; }
    }
    const prev = evMeta[id];
    evMeta[id] = { s, r: reason, sts: Date.now(), ...(prev && prev.mv ? { mv: prev.mv } : {}) };
    saveEvMeta(); renderEvents(); renderEvBadge();
    try { await LH.publishAdmin({ k: 'evst', id, s, r: reason }); }
    catch (err) {
      if (prev) evMeta[id] = prev; else delete evMeta[id];
      saveEvMeta(); renderEvents(); renderEvBadge();
      toast('Could not update the booking.', 'bad');
      return;
    }
    try { await publishEvCfg(evOn()); toast(`${id}: ${EVS[s].label}`, 'ok'); }
    catch (err) { toast(`${id} saved, but the availability shown to customers could not be refreshed. Toggle Event bookings or try again.`, 'bad'); }
  }

  function askEvReason(id, s) {
    const reasons = s === 'declined' ? ['That time is not available', 'We need more notice', 'Capacity is full', 'Unable to host this event'] : ['Cancelled at the customer\'s request', 'The cafe is closed that day', 'Unable to host this event'];
    openModal(`<h3>${s === 'declined' ? 'Decline' : 'Cancel'} booking ${esc(id)}</h3><div class="reason-list">${reasons.map((r) => `<button data-evreason="${esc(r)}">${esc(r)}</button>`).join('')}</div><button class="btn ghost" data-modal-close style="width:100%">Back</button>`);
    $('#modalCard').onclick = (ev) => {
      const b = ev.target.closest('[data-evreason]');
      if (b) { closeModal(); setEvStatus(id, s, b.dataset.evreason); }
    };
  }

  /* Moving a booking to another date or time (the customer asked the cafe to change it). */
  function askMove(id) {
    const e = evk.get(id);
    const s = evStatusOf(id);
    if (!e || !['pending', 'confirmed'].includes(s)) return;
    const EV = LH.EVENT;
    const f = { d: e.d, st: e.st, h: e.h };
    const maxH = (st) => Math.min(EV.MAX_H, Math.floor((EV.CLOSE - st) / 60));
    const starts = [];
    for (let m = EV.OPEN; m <= EV.LAST_START; m += EV.STEP) starts.push(`<option value="${m}"${m === f.st ? ' selected' : ''}>${LH.clock(m)}</option>`);
    const last = new Date(); last.setDate(last.getDate() + EV.DAYS);
    openModal(`<h3>Reschedule ${esc(id)}</h3>
      <p class="muted" style="margin-bottom:12px">${esc(e.n)} · now ${esc(evDay(e.d))}, ${esc(LH.eventRange(e.st, e.h))}</p>
      <label class="muted" for="mvDate">New date</label><input class="pw-in" id="mvDate" type="date" min="${todayKey()}" max="${LH.dateKey(last)}" value="${esc(f.d)}">
      <label class="muted" for="mvStart">Start time</label><select class="pw-in" id="mvStart">${starts.join('')}</select>
      <label class="muted" for="mvHours">Duration</label><select class="pw-in" id="mvHours"></select>
      <p id="mvNote" class="muted" role="status" style="margin:4px 0 12px"></p>
      <div class="acts"><button class="btn primary" id="mvSave">Move booking</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    const sync = () => {
      f.d = $('#mvDate').value;
      f.st = Number($('#mvStart').value);
      f.h = Math.min(f.h, maxH(f.st));
      $('#mvHours').innerHTML = Array.from({ length: maxH(f.st) - EV.MIN_H + 1 }, (_, i) => EV.MIN_H + i).map((h) => `<option value="${h}"${h === f.h ? ' selected' : ''}>${h} hour${h === 1 ? '' : 's'}</option>`).join('');
      const c = LH.validDateKey(f.d) && f.d >= todayKey() && LH.inEventWindow(f.d) ? evConflict({ id, ...f }) : null;
      const problem = !LH.validDateKey(f.d) || f.d < todayKey() || !LH.inEventWindow(f.d) ? `Pick a date within the next ${EV.DAYS} days.`
        : f.d === e.d && f.st === e.st && f.h === e.h ? 'Pick a different date or time.'
          : c ? `Overlaps confirmed booking ${c.id} (${evDay(c.d)}, ${LH.eventRange(c.st, c.h)}). Pick another time.` : '';
      $('#mvNote').textContent = problem || `New total ${fmt(LH.eventQuote(f.h, e.dec).total)}${f.h === e.h ? '' : ` (was ${fmt(e.total)})`}.`;
      $('#mvSave').disabled = !!problem;
    };
    sync();
    $('#mvDate').oninput = sync;
    $('#mvStart').onchange = sync;
    $('#mvHours').onchange = () => { f.h = Number($('#mvHours').value); sync(); };
    $('#mvSave').onclick = () => { closeModal(); moveEv(id, { ...f }); };
  }

  async function moveEv(id, f) {
    const e = evk.get(id);
    if (!e || !['pending', 'confirmed'].includes(evStatusOf(id))) return;
    if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); return; }
    const s = evStatusOf(id);
    const prevM = evMeta[id];
    const was = prevM && prevM.mv && prevM.mv.od ? { od: prevM.mv.od, os: prevM.mv.os, oh: prevM.mv.oh } : { od: e.d, os: e.st, oh: e.h };
    const mv = LH.validMove({ d: f.d, st: f.st, h: f.h, ...was });
    if (!mv) { toast('That time is not valid.', 'bad'); return; }
    if (s === 'confirmed' || s === 'pending') {
      const c = evConflict({ id, d: mv.d, st: mv.st, h: mv.h });
      if (c) { toast(`Overlaps confirmed booking ${c.id}. Pick another time.`, 'bad'); return; }
    }
    evk.set(id, LH.moveEvent(e, mv));
    evMeta[id] = { ...(prevM || { s, r: '', sts: 0 }), mv };
    saveEv(); saveEvMeta(); renderEvents();
    try { await LH.publishAdmin({ k: 'evst', id, s, r: (prevM && prevM.r) || '', mv }); }
    catch (err) {
      evk.set(id, e);
      if (prevM) evMeta[id] = prevM; else delete evMeta[id];
      saveEv(); saveEvMeta(); renderEvents();
      toast('Could not reschedule the booking.', 'bad');
      return;
    }
    try { await publishEvCfg(evOn()); toast(`${id} moved to ${evDay(mv.d)}, ${LH.eventRange(mv.st, mv.h)}`, 'ok'); }
    catch (err) { toast(`${id} moved, but the availability shown to customers could not be refreshed. Toggle Event bookings or try again.`, 'bad'); }
  }

  /* ---------- Menu and store settings ---------- */
  const menuCall = async (op, okMsg) => {
    if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); return false; }
    try { await LH.publishAdmin({ k: 'menu', op }); if (okMsg) toast(okMsg, 'ok'); return true; }
    catch (err) { toast(err && !err.code && err.message ? err.message : 'Could not save the menu change.', 'bad'); return false; }
  };
  const catName = (id) => (MENU.find((c) => c.id === id) || {}).name || '';
  const dietOptions = (cur) => [['v', 'Veg'], ['e', 'Egg'], ['n', 'Non-veg']].map(([v, l]) => `<option value="${v}"${v === cur ? ' selected' : ''}>${l}</option>`).join('');

  const sectionOptions = (cur) => MENU.map((c) => `<option value="${c.id}"${c.id === cur ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  const previewCard = (icon, name, desc, price, best) => `<span class="pi">${esc(icon)}</span><span class="pn"><b>${esc(name)}</b><small>${esc(desc)}</small></span><span class="pp">${fmt(price)}</span>${best ? '<span class="pbest">Bestseller</span>' : ''}`;

  function askItem(id) {
    const it = ITEMS.get(id);
    if (!it || it.gone) return;
    openModal(`<h3>Edit product</h3>
      <div class="mprev" id="miPrev" aria-hidden="true"></div>
      <label class="muted" for="miName">Name</label><input class="pw-in" id="miName" maxlength="50" value="${esc(it.name)}">
      <label class="muted" for="miDesc">Short description (optional)</label><input class="pw-in" id="miDesc" maxlength="90" value="${esc(it.desc || '')}" placeholder="e.g. Slow-brewed with ginger and cardamom">
      <div class="mform">
        <div><label class="muted" for="miPrice">Price (₹)</label><input class="pw-in" id="miPrice" type="number" inputmode="numeric" min="1" max="9999" step="1" value="${it.price}"></div>
        <div><label class="muted" for="miCat">Section</label><select class="pw-in" id="miCat">${sectionOptions(it.cat)}</select></div>
        <div><label class="muted" for="miDiet">Type</label><select class="pw-in" id="miDiet">${dietOptions(it.diet)}</select></div>
        <div><label class="muted" for="miIcon">Emoji</label><input class="pw-in" id="miIcon" maxlength="8" value="${esc(it.icon)}"></div>
      </div>
      <label class="check"><input type="checkbox" id="miBest"${it.best ? ' checked' : ''}> Show as a bestseller</label>
      <p class="muted" style="margin:4px 0 12px">New orders use the new price. Orders already placed keep the price they were placed at.</p>
      <div class="acts"><button class="btn primary" id="miSave">Save changes</button><button class="btn ghost" id="miHide">${it.hide ? 'Show on menu' : 'Hide from menu'}</button><button class="btn ghost" id="miDel">Delete</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    const preview = () => {
      $('#miPrev').innerHTML = previewCard(LH.clean($('#miIcon').value, 8) || it.icon, LH.clean($('#miName').value, 50) || it.name, LH.clean($('#miDesc').value, 90), Math.floor(Number($('#miPrice').value)) || it.price, $('#miBest').checked);
    };
    preview();
    $$('#miName,#miDesc,#miPrice,#miIcon,#miBest').forEach((el) => el.addEventListener('input', preview));
    $('#miSave').onclick = async () => {
      const price = Math.floor(Number($('#miPrice').value));
      if (!(price >= 1 && price <= 9999)) { toast('Enter a price between 1 and 9999', 'bad'); return; }
      const op = { op: 'edit', id };
      const f = { name: LH.clean($('#miName').value, 50), desc: LH.clean($('#miDesc').value, 90), cat: $('#miCat').value, diet: $('#miDiet').value, icon: LH.clean($('#miIcon').value, 8), best: $('#miBest').checked };
      Object.entries(f).forEach(([k, v]) => { if (v !== (k === 'desc' ? it.desc || '' : it[k]) && !(k === 'best' && v === (it.best === true))) op[k] = v; });
      if (Object.keys(op).length > 2 && !(await menuCall(op))) return;
      if (price !== it.price && !(await menuCall({ op: 'price', id, price }))) return;
      closeModal();
      toast(`${ITEMS.get(id).name} saved`, 'ok');
    };
    $('#miHide').onclick = async () => {
      if (await menuCall({ op: 'hide', id, hide: !it.hide }, it.hide ? `${it.name} is back on the menu` : `${it.name} is hidden from customers`)) closeModal();
    };
    $('#miDel').onclick = () => askDeleteItem(id);
  }

  function askDeleteItem(id) {
    const it = ITEMS.get(id);
    if (!it || it.gone) return;
    openModal(`<h3>Delete ${it.icon} ${esc(it.name)}?</h3>
      <p class="muted" style="margin:4px 0 12px">It is removed from the menu and moved to Recently deleted, where you can restore it. Orders already placed keep its name and price. To take it off the menu for now, use Hide instead.</p>
      <div class="acts"><button class="btn danger" id="delYes">Delete product</button><button class="btn ghost" data-modal-close>Keep it</button></div>`);
    $('#delYes').onclick = async () => { if (await menuCall({ op: 'remove', id }, `${it.name} deleted`)) closeModal(); };
  }

  function askAddProduct(cat) {
    openModal(`<h3>Add a product</h3>
      <label class="muted" for="apName">Name</label><input class="pw-in" id="apName" maxlength="50" placeholder="e.g. Cold Coffee">
      <label class="muted" for="apDesc">Short description (optional)</label><input class="pw-in" id="apDesc" maxlength="90" placeholder="e.g. Chilled, creamy and lightly sweet">
      <div class="mform">
        <div><label class="muted" for="apCat">Section</label><select class="pw-in" id="apCat">${sectionOptions(cat)}</select></div>
        <div><label class="muted" for="apPrice">Price (₹)</label><input class="pw-in" id="apPrice" type="number" inputmode="numeric" min="1" max="9999" step="1"></div>
        <div><label class="muted" for="apDiet">Type</label><select class="pw-in" id="apDiet">${dietOptions('v')}</select></div>
        <div><label class="muted" for="apIcon">Emoji (optional)</label><input class="pw-in" id="apIcon" maxlength="8" placeholder="auto if empty"></div>
      </div>
      <label class="check"><input type="checkbox" id="apBest"> Show as a bestseller</label>
      <div class="acts"><button class="btn primary" id="apSave">Add product</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    $('#apSave').onclick = async () => {
      const name = $('#apName').value;
      if (await menuCall({ op: 'add', name, cat: $('#apCat').value, price: Math.floor(Number($('#apPrice').value)), diet: $('#apDiet').value, icon: $('#apIcon').value, desc: $('#apDesc').value, best: $('#apBest').checked }, `${LH.clean(name, 50)} added to the menu`)) closeModal();
    };
  }

  function askEditCategory(id) {
    const c = MENU.find((x) => x.id === id);
    if (!c) return;
    openModal(`<h3>Edit section</h3>
      <label class="muted" for="ecName">Name</label><input class="pw-in" id="ecName" maxlength="40" value="${esc(c.name)}">
      <label class="muted" for="ecIcon">Emoji</label><input class="pw-in" id="ecIcon" maxlength="8" value="${esc(c.icon)}">
      <label class="muted" for="ecTag">Short tagline (optional)</label><input class="pw-in" id="ecTag" maxlength="60" value="${esc(c.tagline)}">
      <div class="acts"><button class="btn primary" id="ecSave">Save section</button><button class="btn ghost" id="ecDel">Delete section</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    $('#ecSave').onclick = async () => {
      const f = { name: LH.clean($('#ecName').value, 40), icon: LH.clean($('#ecIcon').value, 8), tagline: LH.clean($('#ecTag').value, 60) };
      const op = { op: 'editcat', id };
      Object.entries(f).forEach(([k, v]) => { if (v !== c[k]) op[k] = v; });
      if (Object.keys(op).length === 2) { closeModal(); return; }
      if (await menuCall(op, `${f.name || c.name} saved`)) closeModal();
    };
    $('#ecDel').onclick = () => askDeleteCategory(id);
  }

  function askDeleteCategory(id) {
    const c = MENU.find((x) => x.id === id);
    if (!c) return;
    if (MENU.length < 2) { toast('Keep at least one section on the menu.', 'bad'); return; }
    const n = c.all.length;
    const others = MENU.filter((x) => x.id !== id);
    openModal(`<h3>Delete ${c.icon} ${esc(c.name)}?</h3>
      ${n ? `<p class="muted" style="margin:4px 0 12px">This section has ${n} product${n === 1 ? '' : 's'}. What should happen to ${n === 1 ? 'it' : 'them'}?</p>
      <label class="radio"><input type="radio" name="dcMode" value="move" checked> Move to <select class="pw-in" id="dcTo" aria-label="Move products to">${others.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label>
      <label class="radio"><input type="radio" name="dcMode" value="del"> Remove ${n === 1 ? 'it' : 'them'} with the section</label>` : '<p class="muted" style="margin:4px 0 12px">This section is empty.</p>'}
      <p class="muted" style="margin:4px 0 12px">Deleted sections go to Recently deleted, where you can restore them. Orders already placed keep their names and prices.</p>
      <div class="acts"><button class="btn danger" id="dcYes">Delete section</button><button class="btn ghost" data-modal-close>Keep it</button></div>`);
    if (n) $('#dcTo').onchange = () => { $('input[name="dcMode"][value="move"]').checked = true; };
    $('#dcYes').onclick = async () => {
      const op = { op: 'delcat', id };
      if (n && $('input[name="dcMode"]:checked').value === 'move') op.moveTo = $('#dcTo').value;
      if (await menuCall(op, `${c.name} deleted`)) closeModal();
    };
  }

  async function moveCat(id, ids) {
    await menuCall({ op: 'ordcat', ids }, 'Section order saved');
    const b = $(`[data-cat-grip="${id}"]`);
    if (b) b.focus();
  }

  function askAddCategory() {
    openModal(`<h3>New category</h3>
      <label class="muted" for="acName">Name</label><input class="pw-in" id="acName" maxlength="40" placeholder="e.g. Desserts">
      <label class="muted" for="acIcon">Emoji (optional)</label><input class="pw-in" id="acIcon" maxlength="8" placeholder="🍰">
      <label class="muted" for="acTag">Short tagline (optional)</label><input class="pw-in" id="acTag" maxlength="60" placeholder="e.g. Something sweet">
      <p class="muted" style="margin:4px 0 12px">Customers see a category once it has at least one product.</p>
      <div class="acts"><button class="btn primary" id="acSave">Create category</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    $('#acSave').onclick = async () => {
      const name = $('#acName').value;
      if (await menuCall({ op: 'addcat', name, icon: $('#acIcon').value, tagline: $('#acTag').value }, `${LH.clean(name, 40)} created`)) { closeModal(); askAddProduct(LH.slug(LH.clean(name, 40))); }
    };
  }

  function buildMenuAdmin() {
    const hidden = LH.HIDDEN.length ? `<section class="mcat" data-cat="_hidden"><header><span style="font-size:1.5rem">🙈</span><h3>Hidden from customers</h3></header>
      <div class="mgrid">${LH.HIDDEN.map((it) => `<div class="mitem out" data-id="${it.id}"><div class="nm">${it.icon} ${esc(it.name)}<small>${esc(catName(it.cat))} · ${fmt(it.price)}</small></div><button class="btn ghost sm" data-edit-item="${it.id}" aria-label="Edit ${esc(it.name)}">Edit</button><button class="btn ghost sm" data-show-item="${it.id}">Show</button><button class="btn ghost sm" data-del-item="${it.id}" aria-label="Delete ${esc(it.name)}">Delete</button></div>`).join('')}</div></section>` : '';
    const doc = LH.getMenuDoc();
    const bin = [
      ...LH.GONE_CATS.map((c) => `<div class="mitem out" data-bin-cat="${c.id}"><div class="nm">${c.icon} ${esc(c.name)}<small>Section · ${c.all.length} product${c.all.length === 1 ? '' : 's'}</small></div><button class="btn ghost sm" data-restore-cat="${c.id}" aria-label="Restore section ${esc(c.name)}">Restore</button></div>`),
      ...doc.del.map((id) => ITEMS.get(id)).filter((it) => it && !LH.GONE_CATS.some((c) => c.id === it.cat))
        .map((it) => `<div class="mitem out" data-id="${it.id}"><div class="nm">${it.icon} ${esc(it.name)}<small>${esc(catName(it.cat))} · ${fmt(it.price)}</small></div><button class="btn ghost sm" data-restore-item="${it.id}" aria-label="Restore ${esc(it.name)}">Restore</button></div>`)
    ];
    const trash = bin.length ? `<section class="mcat" data-cat="_bin"><header><span style="font-size:1.5rem">🗑️</span><h3>Recently deleted</h3></header><div class="mgrid">${bin.join('')}</div></section>` : '';
    // Sections and products glide to their new places after an edit, reorder, delete or restore.
    LHM.flip($('#menuAdmin'), '.mcat>header, .mitem', (el) => (el.classList.contains('mitem') ? el.dataset.id || `b:${el.dataset.binCat}` : `h:${el.parentElement.dataset.cat}`), () => {
    $('#menuAdmin').innerHTML = MENU.map((c, i) => `<section class="mcat" data-cat="${c.id}" data-ord><header>
      <button class="grip" draggable="true" data-cat-grip="${c.id}" aria-label="Drag to reorder ${esc(c.name)}" title="Drag to reorder">⠿</button><span class="mico">${c.icon}</span>
      <div class="mt"><h3>${esc(c.name)}</h3>${c.tagline ? `<small class="muted">${esc(c.tagline)}</small>` : ''}</div>
      <div class="mtools"><button class="btn ghost sm" data-cat-up="${c.id}"${i ? '' : ' disabled'} aria-label="Move ${esc(c.name)} up">↑</button><button class="btn ghost sm" data-cat-down="${c.id}"${i < MENU.length - 1 ? '' : ' disabled'} aria-label="Move ${esc(c.name)} down">↓</button>
      <button class="btn ghost sm" data-edit-cat="${c.id}">Edit section</button><button class="btn ghost sm" data-add-in="${c.id}">+ Add product</button>${c.items.length ? `<button class="btn ghost sm" data-cat-out="${c.id}">Toggle all</button>` : ''}</div></header>
      <div class="mgrid">${c.items.map((it) => `<div class="mitem" data-id="${it.id}"><div class="nm">${it.icon} ${esc(it.name)}${it.best ? ' <span class="pbest">Bestseller</span>' : ''}<small>${fmt(it.price)}${it.custom ? ' · added by you' : ''}${it.desc ? ` · ${esc(it.desc)}` : ''}</small></div>
        <button class="btn ghost sm" data-edit-item="${it.id}" aria-label="Edit ${esc(it.name)}">Edit</button>
        <label class="switch" title="Available"><input type="checkbox" data-item="${it.id}"><span class="track"></span></label></div>`).join('') || '<p class="muted">No products yet.</p>'}</div></section>`).join('') + hidden + trash;
    });
  }

  function renderConfig() {
    $('#openToggle').checked = draft.open;
    $('#openLbl').textContent = draft.open ? 'Open' : 'Closed';
    $('#prepVal').textContent = draft.prep;
    $('#delToggle').checked = draft.del;
    $('#delLbl').textContent = draft.del ? 'On' : 'Off';
    if (document.activeElement !== $('#noteInput')) $('#noteInput').value = draft.note;
    $$('[data-item]').forEach((cb) => { cb.checked = !draft.oos.has(cb.dataset.item); $(`.mitem[data-id="${cb.dataset.item}"]`).classList.toggle('out', draft.oos.has(cb.dataset.item)); });
    $('#oosCount').textContent = draft.oos.size ? `${draft.oos.size} item(s) sold out` : 'Everything is available';
    $('#soundToggle').checked = soundOn;
    $('#soundBtn').classList.toggle('off', !soundOn);
    applyAppTheme(draft.theme);
    renderThemeGrid();
    filterMenuAdmin();
  }

  function filterMenuAdmin() {
    const q = $('#menuSearch').value.trim().toLowerCase();
    $$('.mitem').forEach((el) => { const it = ITEMS.get(el.dataset.id); el.hidden = !!q && !(it ? it.name : el.dataset.binCat).toLowerCase().includes(q); });
    $$('.mcat').forEach((s) => { s.hidden = !!q && !$$('.mitem:not([hidden])', s).length; });
  }

  function renderConn(info) {
    const i = info || LH.getRelay();
    const pill = $('#livePill');
    const up = i.orders && i.ops;
    pill.classList.toggle('up', up); pill.classList.toggle('down', !up);
    $('span', pill).textContent = up ? 'Live' : (i.orders || i.ops ? 'Partially connected' : 'Reconnecting');
    const row = (l, v) => `<div class="conn-row"><span>${l}</span><b>${v}</b></div>`;
    const why = (k) => (!i[k] && i.why && i.why[k] ? `<div class="muted" style="font-size:12px;margin:-4px 0 6px">${esc(i.why[k])}</div>` : '');
    $('#connInfo').innerHTML = row('Orders channel', i.orders ? '🟢 connected' : '🟠 reconnecting') + why('orders') + row('Status channel', i.ops ? '🟢 connected' : '🟠 reconnecting') + why('ops') + row('Queued messages', i.queued || 0) + row('Orders stored', orders.size);
  }

  /* ---------- Coupons (owner manages; the relay enforces them online and at the counter) ---------- */
  let couponList = [], couponLoaded = false, couponErr = '';
  async function loadCoupons() {
    try { couponList = await LH.listCoupons(); couponErr = ''; } catch (e) { couponErr = e && e.code === 'permission-denied' ? 'Coupons are not available yet. Publish the latest Firestore rules.' : String((e && e.message) || 'Could not load coupons').slice(0, 140); }
    couponLoaded = true; renderCoupons();
  }
  const istDay = (ms) => (ms ? new Date(ms + 19800000).toISOString().slice(0, 10) : '');
  const dayMs = (v, end) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T${end ? '23:59:59' : '00:00:00'}+05:30`) : 0);
  const couponState = (c) => {
    const t = Date.now();
    if (c.on === false) return ['Paused', ''];
    if (c.to && t > c.to) return ['Expired', 'warn'];
    if (c.from && t < c.from) return ['Scheduled', ''];
    if (c.lim && (c.used || 0) >= c.lim) return ['Used up', 'warn'];
    return ['Live', 'ok'];
  };
  function renderCoupons() {
    const box = $('#cpList');
    if (!box) return;
    if (!couponLoaded) { box.innerHTML = '<p class="muted">Loading coupons…</p>'; loadCoupons(); return; }
    if (couponErr) { box.innerHTML = `<p class="muted" role="alert">${esc(couponErr)}</p>`; return; }
    const where = { on: 'Online', ctr: 'Counter', both: 'Online + counter' };
    box.innerHTML = couponList.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Code</th><th>Offer</th><th>Where</th><th>Used</th><th>Valid</th><th>Status</th><th></th></tr></thead><tbody>${couponList.map((c) => {
      const [st, kind] = couponState(c);
      return `<tr><td class="oid">${esc(c.code)}${c.pub ? '<br><span class="muted">shown to customers</span>' : ''}</td><td>${esc(c.lbl || '')}${c.first ? '<br><span class="muted">first order only</span>' : ''}${c.pp ? `<br><span class="muted">${c.pp} per customer</span>` : ''}</td><td>${where[c.ch] || ''}</td><td>${c.used || 0}${c.lim ? ` / ${c.lim}` : ''}</td><td>${c.from || c.to ? `${c.from ? new Date(c.from).toLocaleDateString('en-IN') : 'now'} to ${c.to ? new Date(c.to).toLocaleDateString('en-IN') : 'no end'}` : 'always'}</td><td><span class="chip ${kind}">${st}</span></td>
<td class="ct-racts"><button class="btn ghost sm" data-cp-edit="${esc(c.code)}">Edit</button><button class="btn ghost sm" data-cp-toggle="${esc(c.code)}">${c.on === false ? 'Resume' : 'Pause'}</button>${c.used ? '' : `<button class="btn danger sm" data-cp-del="${esc(c.code)}">Delete</button>`}</td></tr>`;
    }).join('')}</tbody></table></div>` : '<p class="muted">No coupons yet. Create one to offer a discount online and at the counter.</p>';
  }
  function askCoupon(code) {
    const c = couponList.find((x) => x.code === code) || { t: 'pct', ch: 'both', on: true, pub: true, svc: [], v: 10, cap: 0, min: 0 };
    const isNew = !code;
    const items = MENU.flatMap((cat) => cat.items);
    const itemOpts = (cur) => items.map((it) => `<option value="${esc(it.id)}"${it.id === cur ? ' selected' : ''}>${esc(it.name)}</option>`).join('');
    const pair = (s) => { const i = String(s || '').lastIndexOf(':'); return i > 0 ? [s.slice(0, i), Number(s.slice(i + 1)) || 1] : ['', 1]; };
    const [bid, bq] = pair(c.buy), [gid, gq] = pair(c.get);
    const chk = (v, on) => `<label class="check"><input type="checkbox" data-svc="${v}"${on ? ' checked' : ''}> ${{ dine: 'Dine-in', take: 'Takeaway', deliver: 'Home delivery' }[v]}</label>`;
    openModal(`<h3>${isNew ? 'New coupon' : `Edit ${esc(c.code)}`}</h3>
      <div class="mform">
        <div><label class="muted" for="cpCode">Code</label><input class="pw-in" id="cpCode" maxlength="16" value="${esc(c.code || '')}"${isNew ? '' : ' disabled'} placeholder="e.g. WELCOME10" autocapitalize="characters"></div>
        <div><label class="muted" for="cpType">Type</label><select class="pw-in" id="cpType">${Object.entries(LH.COUPON_TYPES).map(([k, l]) => `<option value="${k}"${c.t === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <div data-for="pct flat"><label class="muted" for="cpV" id="cpVLbl">Value</label><input class="pw-in" id="cpV" type="number" inputmode="numeric" min="1" max="100000" value="${c.v || ''}"></div>
        <div data-for="pct"><label class="muted" for="cpCap">Max discount (₹, 0 = none)</label><input class="pw-in" id="cpCap" type="number" inputmode="numeric" min="0" value="${c.cap || 0}"></div>
        <div data-for="bxgy"><label class="muted" for="cpBuy">Customer buys</label><select class="pw-in" id="cpBuy">${itemOpts(bid)}</select></div>
        <div data-for="bxgy"><label class="muted" for="cpBq">Quantity</label><input class="pw-in" id="cpBq" type="number" min="1" max="25" value="${bq}"></div>
        <div data-for="bxgy"><label class="muted" for="cpGet">Gets free</label><select class="pw-in" id="cpGet">${itemOpts(gid)}</select></div>
        <div data-for="bxgy"><label class="muted" for="cpGq">Quantity</label><input class="pw-in" id="cpGq" type="number" min="1" max="25" value="${gq}"></div>
        <div><label class="muted" for="cpMin">Minimum order (₹)</label><input class="pw-in" id="cpMin" type="number" inputmode="numeric" min="0" value="${c.min || 0}"></div>
        <div><label class="muted" for="cpCh">Works</label><select class="pw-in" id="cpCh"><option value="both"${c.ch === 'both' ? ' selected' : ''}>Online and counter</option><option value="on"${c.ch === 'on' ? ' selected' : ''}>Online only</option><option value="ctr"${c.ch === 'ctr' ? ' selected' : ''}>Counter only</option></select></div>
        <div><label class="muted" for="cpFrom">Starts (optional)</label><input class="pw-in" id="cpFrom" type="date" value="${istDay(c.from)}"></div>
        <div><label class="muted" for="cpTo">Ends (optional)</label><input class="pw-in" id="cpTo" type="date" value="${istDay(c.to)}"></div>
        <div><label class="muted" for="cpLim">Total uses (0 = unlimited)</label><input class="pw-in" id="cpLim" type="number" min="0" value="${c.lim || 0}"></div>
        <div><label class="muted" for="cpPp">Uses per customer (0 = unlimited)</label><input class="pw-in" id="cpPp" type="number" min="0" value="${c.pp || 0}"></div>
      </div>
      <div class="muted" style="margin:6px 0 2px">Only for (none ticked = every kind of order)</div><div id="cpSvc">${['dine', 'take', 'deliver'].map((v) => chk(v, (c.svc || []).includes(v))).join('')}</div>
      <label class="check"><input type="checkbox" id="cpFirst"${c.first ? ' checked' : ''}> First order only (checked by mobile number)</label>
      <label class="check"><input type="checkbox" id="cpPub"${c.pub ? ' checked' : ''}> Show to customers at checkout (otherwise they must know the code)</label>
      <label class="muted" for="cpLbl">Description shown to customers (optional)</label><input class="pw-in" id="cpLbl" maxlength="120" value="${esc(c.lbl || '')}" placeholder="Made automatically if left empty">
      <p class="muted" style="margin:4px 0 12px">Coupons cannot be combined with the counter's manual discount. Customers need the internet to use a coupon.</p>
      <div class="acts"><button class="btn primary" id="cpSave">${isNew ? 'Create coupon' : 'Save changes'}</button><button class="btn ghost" data-modal-close>Cancel</button></div>`);
    const sync = () => {
      const t = $('#cpType').value;
      $$('#modalCard [data-for]').forEach((el) => { el.hidden = !el.dataset.for.split(' ').includes(t); });
      $('#cpVLbl').textContent = t === 'pct' ? 'Percent off (1 to 100)' : 'Amount off (₹)';
      if (t === 'ship') { $('#cpCh').value = 'on'; }
      $('#cpCh').disabled = t === 'ship';
    };
    $('#cpType').onchange = sync; sync();
    $('#cpSave').onclick = async () => {
      const f = {
        code: $('#cpCode').value, t: $('#cpType').value, v: $('#cpV').value, cap: $('#cpCap').value, min: $('#cpMin').value, ch: $('#cpCh').value,
        from: dayMs($('#cpFrom').value, false), to: dayMs($('#cpTo').value, true), lim: $('#cpLim').value, pp: $('#cpPp').value,
        buyId: $('#cpBuy').value, buyQ: $('#cpBq').value, getId: $('#cpGet').value, getQ: $('#cpGq').value,
        svc: $$('#cpSvc input:checked').map((i) => i.dataset.svc), first: $('#cpFirst').checked, pub: $('#cpPub').checked, on: c.on !== false, lbl: $('#cpLbl').value
      };
      if (isNew && couponList.some((x) => x.code === String(f.code).toUpperCase())) { toast('That code already exists', 'bad'); return; }
      try { LH.cleanCoupon(f); await LH.saveCoupon(f); } catch (e) { toast(String((e && e.message) || 'Could not save the coupon').slice(0, 140), 'bad'); return; }
      closeModal(); toast(isNew ? 'Coupon created' : 'Coupon saved', 'ok'); loadCoupons();
    };
  }
  async function couponAction(e) {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'cpNew') { askCoupon(''); return; }
    const code = b.dataset.cpEdit || b.dataset.cpToggle || b.dataset.cpDel;
    const c = couponList.find((x) => x.code === code);
    if (!c) return;
    if (b.dataset.cpEdit) { askCoupon(code); return; }
    try {
      if (b.dataset.cpToggle) {
        await LH.saveCoupon({ ...c, buyId: String(c.buy || '').split(':')[0], buyQ: String(c.buy || '').split(':')[1], getId: String(c.get || '').split(':')[0], getQ: String(c.get || '').split(':')[1], on: c.on === false });
        toast(c.on === false ? `${code} is live again` : `${code} paused`, 'ok');
      } else if (window.confirm(`Delete coupon ${code}? This cannot be undone.`)) { await LH.deleteCoupon(code); toast(`${code} deleted`, 'ok'); } else return;
    } catch (err) { toast(String((err && err.message) || 'Could not change the coupon').slice(0, 140), 'bad'); return; }
    loadCoupons();
  }

  function renderAll() { renderKpis(); renderFbBadge(); renderEvBadge(); renderTkBadge(); renderBoard(); renderConfig(); renderConn(); if ($('#tab-analytics').classList.contains('on')) renderAnalytics(); if ($('#tab-history').classList.contains('on')) renderHistory(); if ($('#tab-counter').classList.contains('on')) window.LHCounter.refresh(); if ($('#tab-deliveries').classList.contains('on')) renderDeliveries(); if ($('#tab-events').classList.contains('on')) renderEvents(); if ($('#tab-perks').classList.contains('on')) renderPerks(); if ($('#tab-coupons').classList.contains('on')) renderCoupons(); if ($('#tab-feedback').classList.contains('on')) { renderFeedback(); markFbSeen(); renderFbBadge(); } }

  /* ---------- UI wiring ---------- */
  const TABS = { orders: ['Live orders', 'Real-time kitchen board'], counter: ['Counter', 'Take an order, bill it and print it'], deliveries: ['Deliveries', 'Customer locations and live rider tracking'], events: ['Event bookings', 'Parties, celebrations and meetups at the cafe'], perks: ['Perks & tokens', 'Free parking and the kids play area'], coupons: ['Coupons', 'Discounts for online orders and the counter'], analytics: ['Analytics', 'Sales and performance insights'], menu: ['Menu & stock', 'Control availability on the storefront instantly'], history: ['Order history', 'Search, filter and export'], feedback: ['Customer feedback', 'Star ratings and comments about orders, products and service'], settings: ['Settings', 'Alerts, connection and data'] };
  function showTab(name) {
    if (!TABS[name]) name = 'orders';
    const was = $('.tab.on');
    const swap = () => {
      $$('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
      $$('.tab').forEach((t) => t.classList.toggle('on', t.id === `tab-${name}`));
      moveInk();
      $('#tabTitle').textContent = TABS[name][0]; $('#tabSub').textContent = TABS[name][1];
      if (name === 'analytics') { LH.loadHistory && LH.loadHistory('orders'); renderAnalytics(); }
      if (name === 'history') { LH.loadHistory && LH.loadHistory('orders'); renderHistory(); }
      if (name === 'counter') window.LHCounter.show();
      if (name === 'deliveries') renderDeliveries();
      if (name === 'events') { LH.loadHistory && LH.loadHistory('events'); renderEvents(); }
      if (name === 'perks') { LH.loadHistory && LH.loadHistory('tokens'); renderPerks(); }
      if (name === 'coupons') { couponLoaded = false; renderCoupons(); }
      if (name === 'feedback') { LH.loadHistory && LH.loadHistory('feedback'); fbNewSince = fbSeen; renderFeedback(); markFbSeen(); renderFbBadge(); }
      history.replaceState(null, '', `#${name}`);
      if (started) scrollTo({ top: 0, behavior: 'auto' });
    };
    const changed = started && was && was.id !== `tab-${name}`;
    // Tab morphs: the content pane cross-fades under the View Transitions API; the
    // title rise + content stagger are the fallback where the API is missing or motion is off.
    if (changed && document.startViewTransition && !LHM.reduce && document.visibilityState === 'visible') {
      const t = document.startViewTransition(swap);
      // A newer transition skips this one; every promise it exposes then rejects and must be swallowed.
      if (t) ['updateCallbackDone', 'ready', 'finished'].forEach((k) => { if (t[k] && t[k].catch) t[k].catch(() => {}); });
      return;
    }
    swap();
    if (changed) {
      LHM.rise($('#tabTitle'));
      LHM.stagger($$(`#tab-${name} :is(.kpi, .panel, .mcat, .fbcard, .col, .ev-card)`), [{ transform: 'translateY(1.4rem) scale(.97)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 60, gap: 40, max: 12, spring: 'snap' });
    }
  }

  /* ---------- Quick actions (Ctrl/Cmd+K): jump to a tab, a product or a section ---------- */
  // The gold nav ink glides to the active tab.
  function moveInk() {
    const nav = $('#nav');
    let ink = $('.nav-ink', nav);
    const b = $('#nav button.on');
    if (!ink) {
      ink = document.createElement('span');
      ink.className = 'nav-ink';
      ink.setAttribute('aria-hidden', 'true');
      ink.style.transition = 'none';
      nav.prepend(ink);
      nav.classList.add('has-ink');
      requestAnimationFrame(() => requestAnimationFrame(() => { ink.style.transition = ''; }));
    }
    if (!b || !b.offsetWidth) { ink.style.opacity = '0'; return; }
    ink.style.opacity = '1';
    ink.style.width = `${b.offsetWidth}px`;
    ink.style.height = `${b.offsetHeight}px`;
    ink.style.transform = `translate(${b.offsetLeft}px,${b.offsetTop}px)`;
  }
  function openPalette() {
    const cmds = [
      ...Object.entries(TABS).map(([k, v]) => ({ k: `Go to ${v[0]}`, run: () => showTab(k) })),
      { k: 'Add a product', run: () => askAddProduct('') },
      { k: 'Add a section', run: askAddCategory },
      ...MENU.map((c) => ({ k: `Edit section ${c.name}`, hint: c.icon, run: () => { showTab('menu'); askEditCategory(c.id); } })),
      ...[...ITEMS.values()].filter((i) => !i.gone).map((i) => ({ k: `Edit ${i.name}`, hint: `${i.icon} ${fmt(i.price)}`, run: () => { showTab('menu'); askItem(i.id); } }))
    ];
    let sel = 0;
    let shown = [];
    openModal(`<h3>Quick actions</h3><input class="pw-in" id="cpIn" role="combobox" aria-expanded="true" aria-controls="cpList" autocomplete="off" placeholder="Type a tab, product or section..."><div class="cp-list" id="cpList" role="listbox"></div>`);
    const draw = () => {
      const q = $('#cpIn').value.trim().toLowerCase();
      shown = cmds.filter((c) => c.k.toLowerCase().includes(q)).slice(0, 8);
      sel = Math.min(sel, Math.max(0, shown.length - 1));
      $('#cpList').innerHTML = shown.map((c, i) => `<button role="option" aria-selected="${i === sel}" class="cp-item${i === sel ? ' on' : ''}" data-cp="${i}">${esc(c.k)}${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</button>`).join('') || '<p class="muted">Nothing matches.</p>';
    };
    const go = (i) => { const c = shown[i]; if (c) { closeModal(); c.run(); } };
    $('#cpIn').addEventListener('input', () => { sel = 0; draw(); });
    $('#cpIn').addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, Math.min(shown.length - 1, sel + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); go(sel); }
    });
    $('#cpList').addEventListener('click', (e) => { const b = e.target.closest('[data-cp]'); if (b) go(Number(b.dataset.cp)); });
    draw();
    LHM.stagger($$('#cpList .cp-item'), [{ transform: 'translateY(.7rem)', opacity: 0 }, { transform: 'none', opacity: 1 }], { delay: 120, gap: 35, spring: 'snap' });
    $('#cpIn').focus();
  }

  /* ---------- Background notifications (Web Push) ---------- */
  function renderPush() {
    const p = LH.pushPermission();
    const on = p === 'granted' && store.get('pushAdmin', false);
    const btn = $('#notifyBtn');
    btn.textContent = p === 'unsupported' ? 'Not supported' : p === 'denied' ? 'Blocked' : on ? 'Turn off' : 'Enable';
    btn.disabled = p === 'unsupported' || p === 'denied';
    $('#pushInfo').textContent = p === 'unsupported' ? 'This browser cannot receive background notifications. On iPhone, add the console to the Home Screen first.'
      : p === 'denied' ? 'Blocked in the browser settings. Allow notifications for this site to turn them on.'
        : on ? 'On: new orders, cancellations and bookings reach this device even when the console is closed.' : 'Get new orders, cancellations and bookings on this device even when the console is closed.';
    // A computer only receives pushes while its browser is running; phones are woken by the system.
    if (p === 'granted' && !/Android|iPhone|iPad/.test(navigator.userAgent)) $('#pushInfo').textContent += ' On a computer, keep Chrome or Edge running in the background (browser settings, System, "Continue running background apps when closed").';
    $('#testPush').hidden = !on;
    $('#pushBar').hidden = on || p === 'unsupported' || p === 'denied' || Date.now() - store.get('pushBarX', 0) < 864e5;
    if (p === 'granted') {
      LH.pushLastSeen().then((t) => { $('#pushInfo').textContent += t ? ` Last notification received on this device: ${ago(t)}.` : ' No notification has reached this device yet.'; });
    }
  }
  // A device that already agreed re-registers on every start, so a rotated browser subscription never goes quiet.
  function initPush() {
    renderPush();
    if (LH.pushPermission() === 'granted' && !store.get('pushOff', false)) LH.pushEnable('admin', null, false).then(renderPush);
    if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => { const h = e.data && e.data.lhGo; if (typeof h === 'string' && TABS[h.slice(1)]) showTab(h.slice(1)); });
  }

  function wireUI() {
    $('#cmdBtn').addEventListener('click', openPalette);
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && started && !$('#app').hidden) { e.preventDefault(); openPalette(); }
    });
    $('#nav').addEventListener('click', (e) => { const b = e.target.closest('button[data-tab]'); if (b) showTab(b.dataset.tab); });
    $('#tab-coupons').addEventListener('click', couponAction);
    showTab(location.hash.slice(1));
    $('#histStatus').insertAdjacentHTML('beforeend', Object.entries(STATUS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join(''));
    $('#histSearch').addEventListener('input', renderHistory);
    $('#histBody').addEventListener('click', (e) => {
      const b = e.target.closest('[data-inv],[data-bill],[data-dl]');
      if (!b) return;
      if (b.dataset.inv) printInvoice(orders.get(b.dataset.inv));
      else if (b.dataset.bill) printBill(orders.get(b.dataset.bill));
      else if (orders.get(b.dataset.dl)) window.LHCounter.download(orders.get(b.dataset.dl));
    });
    $('#histStatus').addEventListener('change', renderHistory);
    $('#histSvc').addEventListener('change', renderHistory);
    ['fbRating', 'fbSvc', 'fbShow'].forEach((id) => $(`#${id}`).addEventListener('change', renderFeedback));
    $('#fbSearch').addEventListener('input', renderFeedback);
    $('#evSearch').addEventListener('input', renderEvents);
    $('#evFilter').addEventListener('change', renderEvents);
    $('#evToggle').addEventListener('change', async (e) => {
      const on = e.target.checked;
      $('#evLbl').textContent = on ? 'On' : 'Off';
      if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); renderEvents(); return; }
      try { await publishEvCfg(on); toast(on ? 'Event bookings are on' : 'Event bookings are off', 'ok'); }
      catch (err) { toast('Could not publish the change.', 'bad'); renderEvents(); }
    });
    $('#evList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-evact]');
      if (!b) return;
      const act = b.dataset.evact;
      if (act === 'declined' || act === 'cancelled') askEvReason(b.dataset.evid, act); else if (act === 'move') askMove(b.dataset.evid); else setEvStatus(b.dataset.evid, act);
    });
    ['parkToggle', 'kidsToggle'].forEach((id) => $(`#${id}`).addEventListener('change', async () => {
      const park = $('#parkToggle').checked, kids = $('#kidsToggle').checked;
      $('#parkLbl').textContent = park ? 'On' : 'Off';
      $('#kidsLbl').textContent = kids ? 'On' : 'Off';
      if (!LH.getRelay().ops) { toast('Still connecting. Try again in a moment.', 'bad'); renderPerks(); return; }
      try {
        await LH.publishAdmin({ k: 'perkcfg', park, kids });
        toast(`Parking tokens ${park ? 'on' : 'off'} · Kids play area ${kids ? 'on' : 'off'}`, 'ok');
      } catch (err) { toast('Could not publish the change.', 'bad'); renderPerks(); }
    }));
    $('#parkList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pkact]');
      if (b) setPkStatus(b.dataset.pkid, b.dataset.pkact);
    });
    $('#kdList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-kdact]');
      if (!b) return;
      const act = b.dataset.kdact;
      if (act === 'declined' || act === 'cancelled') askKdReason(b.dataset.kdid, act); else setKdStatus(b.dataset.kdid, act);
    });
    const gliders = [];
    const seg = (sel, set) => {
      const box = $(sel);
      const move = LHM.glider(box);
      gliders.push(move);
      box.addEventListener('click', (e) => { const b = e.target.closest('button[data-v]'); if (!b) return; $$('button', box).forEach((x) => x.classList.toggle('on', x === b)); move(); set(b.dataset.v); });
    };
    seg('#boardSvc', (v) => { boardSvc = v; renderBoard(); });
    seg('#anSvc', (v) => { anSvc = v; renderAnalytics(); });
    $('#nav').addEventListener('click', () => requestAnimationFrame(() => gliders.forEach((g) => g())));
    $('#dvList').addEventListener('click', (e) => { const b = e.target.closest('[data-dv]'); if (b) dvSelect(b.dataset.dv); });
    $('#dvInfo').addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && dv.id) doAct(b.dataset.act, dv.id); });
    $('#dvFit').addEventListener('click', () => { dv.moved = false; dvDrawMap(); });
    $('#dvAll').addEventListener('click', dvFitAll);
    $('#menuSearch').addEventListener('input', filterMenuAdmin);
    $('#exportCsv').addEventListener('click', exportCsv);
    $('#exportCsv2').addEventListener('click', exportCsv);

    $('#openToggle').addEventListener('change', (e) => { draft.open = e.target.checked; renderConfig(); pushConfig(); });
    $('#delToggle').addEventListener('change', (e) => { draft.del = e.target.checked; renderConfig(); renderBoard(); pushConfig(); });
    $('#rideBar').addEventListener('click', (e) => { if (e.target.closest('[data-ride-stop]')) { ride.ids.clear(); saveRide(); ensureWatch(); renderRide(); renderBoard(); } });
    $('#prepDec').addEventListener('click', () => { draft.prep = Math.max(1, draft.prep - 1); renderConfig(); pushConfig(); });
    $('#prepInc').addEventListener('click', () => { draft.prep = Math.min(180, draft.prep + 1); renderConfig(); pushConfig(); });
    $('#noteInput').addEventListener('input', (e) => { draft.note = LH.clean(e.target.value, 120); pushConfig(600); });
    $('#menuAdmin').addEventListener('change', (e) => {
      const id = e.target.dataset.item;
      if (!id) return;
      if (e.target.checked) draft.oos.delete(id); else draft.oos.add(id);
      renderConfig(); pushConfig();
    });
    $('#menuAdmin').addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit-item]');
      if (edit) { askItem(edit.dataset.editItem); return; }
      const add = e.target.closest('[data-add-in]');
      if (add) { askAddProduct(add.dataset.addIn); return; }
      const show = e.target.closest('[data-show-item]');
      if (show) { menuCall({ op: 'hide', id: show.dataset.showItem, hide: false }, 'Item is back on the menu'); return; }
      const del = e.target.closest('[data-del-item]');
      if (del) { askDeleteItem(del.dataset.delItem); return; }
      const ec = e.target.closest('[data-edit-cat]');
      if (ec) { askEditCategory(ec.dataset.editCat); return; }
      const step = e.target.closest('[data-cat-up],[data-cat-down]');
      if (step) {
        const id = step.dataset.catUp || step.dataset.catDown;
        const ids = MENU.map((c) => c.id);
        const i = ids.indexOf(id);
        const j = i + (step.dataset.catUp ? -1 : 1);
        if (i < 0 || j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        moveCat(id, ids);
        return;
      }
      const rc = e.target.closest('[data-restore-cat]');
      if (rc) { menuCall({ op: 'restorecat', id: rc.dataset.restoreCat }, 'Section restored'); return; }
      const ri = e.target.closest('[data-restore-item]');
      if (ri) { menuCall({ op: 'restore', id: ri.dataset.restoreItem }, 'Product restored'); return; }
      const b = e.target.closest('[data-cat-out]');
      if (!b) return;
      const ids = MENU.find((c) => c.id === b.dataset.catOut).items.map((i) => i.id);
      const allOut = ids.every((id) => draft.oos.has(id));
      ids.forEach((id) => (allOut ? draft.oos.delete(id) : draft.oos.add(id)));
      renderConfig(); pushConfig();
    });
    // Drag a section by its grip; the arrow buttons do the same for keyboards and touch screens.
    let dragCat = '';
    const dropMarks = () => $$('.mcat.drop-before,.mcat.drop-after,.mcat.dragging').forEach((s) => s.classList.remove('drop-before', 'drop-after', 'dragging'));
    $('#menuAdmin').addEventListener('dragstart', (e) => {
      const g = e.target.closest('[data-cat-grip]');
      if (!g) return;
      dragCat = g.dataset.catGrip;
      const s = g.closest('.mcat');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragCat);
      e.dataTransfer.setDragImage(s, 24, 24);
      s.classList.add('dragging');
    });
    $('#menuAdmin').addEventListener('dragover', (e) => {
      const s = dragCat && e.target.closest('.mcat[data-ord]');
      if (!s) return;
      e.preventDefault();
      $$('.mcat.drop-before,.mcat.drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      const r = s.getBoundingClientRect();
      s.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
    });
    $('#menuAdmin').addEventListener('drop', (e) => {
      const s = dragCat && e.target.closest('.mcat[data-ord]');
      if (!s) return;
      e.preventDefault();
      const id = dragCat;
      const after = s.classList.contains('drop-after');
      dropMarks(); dragCat = '';
      if (s.dataset.cat === id) return;
      const ids = MENU.map((c) => c.id).filter((x) => x !== id);
      ids.splice(ids.indexOf(s.dataset.cat) + (after ? 1 : 0), 0, id);
      moveCat(id, ids);
    });
    $('#menuAdmin').addEventListener('dragend', () => { dropMarks(); dragCat = ''; });
    $('#restockAll').addEventListener('click', () => { draft.oos.clear(); renderConfig(); pushConfig(); });
    $('#addProduct').addEventListener('click', () => askAddProduct(''));
    $('#addCategory').addEventListener('click', askAddCategory);

    const toggleSound = () => { soundOn = !soundOn; store.set('sound', soundOn); if (soundOn) chime(); renderConfig(); };
    $('#soundBtn').addEventListener('click', toggleSound);
    $('#soundToggle').addEventListener('change', toggleSound);
    $('#testSound').addEventListener('click', chime);
    $('#notifyBtn').addEventListener('click', async () => {
      if (store.get('pushAdmin', false) && LH.pushPermission() === 'granted') {
        await LH.pushDisable();
        toast('Background notifications are off for this device', 'ok');
      } else {
        const r = await LH.pushEnable('admin', null, true);
        toast(r === 'on' ? 'Background notifications are on for this device' : r === 'denied' ? 'Notifications are blocked in the browser settings' : r === 'unsupported' ? 'This browser cannot receive background notifications' : r === 'default' ? 'Notifications were not allowed' : `Could not turn on notifications (${LH.pushWhy() || 'no answer from the relay'}).`, r === 'on' ? 'ok' : 'bad');
      }
      renderPush();
    });
    $('#pushBarOn').addEventListener('click', () => $('#notifyBtn').click());
    $('#pushBarX').addEventListener('click', () => { store.set('pushBarX', Date.now()); renderPush(); });
    $('#checkPush').addEventListener('click', async () => {
      $('#pushCheck').textContent = 'Checking...';
      $('#pushCheck').textContent = await LH.pushCheck();
    });
    $('#testPush').addEventListener('click', async () => {
      const ok = await LH.pushTest();
      toast(ok ? 'Test notification sent. It should appear within a few seconds.' : `The test notification could not be sent (${LH.pushWhy() || 'no answer from the relay'}).`, ok ? 'ok' : 'bad');
      setTimeout(renderPush, 4000);
    });
    $('#retrySend').addEventListener('click', () => { LH.flush(); toast('Retrying...'); });
    $('#ghSave').addEventListener('click', () => {
      const v = $('#ghToken').value.trim();
      if (!/^[A-Za-z0-9_]{20,255}$/.test(v)) { toast('That does not look like a GitHub token.', 'bad'); return; }
      toast('GitHub tokens are no longer kept in the browser; emails are sent through the relay.', 'bad'); $('#ghToken').value = '';
    });
    $('#ghClear').addEventListener('click', () => { store.del('ghToken'); renderMail(); toast('Token removed', 'ok'); });
    $('#mailNow').addEventListener('click', (e) => runNow(e.currentTarget, 'mailer.yml', null, 'Email service started'));
    $('#reportNow').addEventListener('click', (e) => runNow(e.currentTarget, 'daily-report.yml', null, 'Report on its way'));
    renderMail();
    // Firestore REST with the owner's own ID token: the rules, not the console, decide whether destructive work is allowed.
    const fsDocsUrl = () => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(window.LH_FIREBASE.projectId)}/databases/(default)/documents`;
    const ownerREST = async (tok, path, init = {}) => {
      const headers = { Authorization: `Bearer ${tok}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) };
      const r = await fetch(`${fsDocsUrl()}${path}`, { ...init, headers });
      if (!r.ok) throw new Error(`owner REST ${init.method || 'GET'} ${path.split('?')[0]} -> ${r.status}`);
      return r;
    };
    const ownerStampStore = async (tok, ts, wipe) => {
      const mask = wipe ? 'updateMask.fieldPaths=clr&updateMask.fieldPaths=wipe' : 'updateMask.fieldPaths=clr';
      const fields = { clr: { integerValue: String(ts) }, ...(wipe ? { wipe: { integerValue: String(ts) } } : {}) };
      await ownerREST(tok, `/config/store?${mask}`, { method: 'PATCH', body: JSON.stringify({ fields }) });
    };
    const ownerDeleteCollection = async (tok, col) => {
      for (;;) {
        const r = await ownerREST(tok, `/${encodeURIComponent(col)}?pageSize=300`);
        const docs = (await r.json()).documents || [];
        if (!docs.length) return;
        await ownerREST(tok, ':commit', { method: 'POST', body: JSON.stringify({ writes: docs.map((d) => ({ delete: d.name })) }) });
        if (docs.length < 300) return;
      }
    };
    const ownerClear = async (tok, wipe) => {
      const ts = Date.now();
      await ownerStampStore(tok, ts, wipe);
      const cols = wipe
        ? ['orders', 'feedback', 'events', 'evstatus', 'status', 'mail', 'mailq', 'parking', 'pstatus', 'kids', 'kstatus']
        : ['orders', 'status'];
      for (const col of cols) await ownerDeleteCollection(tok, col);
      return ts;
    };

    // Checks the owner's password without touching the current sign-in; the token is only used for the owner-only REST calls below.
    const ownerSignIn = async (password) => {
      try {
        const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(window.LH_FIREBASE.apiKey)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: OWNER_EMAIL, password, returnSecureToken: true })
        });
        if (r.ok) return { res: 'ok', tok: String((await r.json().catch(() => ({}))).idToken || '') };
        const m = String(((await r.json().catch(() => ({}))).error || {}).message || '');
        return { res: /TOO_MANY_ATTEMPTS/.test(m) ? 'busy' : r.status === 400 ? 'wrong' : 'error' };
      } catch (err) { return { res: 'error' }; }
    };
    // Signed in as the owner already: no password prompt (destructive actions still ask for a plain confirmation).
    const askOwner = async (title, text, label, run, cls = 'danger') => {
      const me = await LH.admin.current().catch(() => null);
      if (me && String(me.email || '').toLowerCase() === OWNER_EMAIL) {
        if (cls === 'primary') { await run(await me.getIdToken()); return; }
        openModal(`<h3>${esc(title)}</h3><p class="muted" style="margin-bottom:12px">${esc(text)}</p>
          <button class="btn ${cls}" id="confirmClear" type="button" style="width:100%;margin-bottom:8px">${esc(label)}</button>
          <button class="btn ghost" data-modal-close style="width:100%">Cancel</button>`);
        $('#modalCard').onclick = null;
        $('#confirmClear').addEventListener('click', async () => { closeModal(); await run(await me.getIdToken()); });
        return;
      }
      openModal(`<h3>${esc(title)}</h3><p class="muted" style="margin-bottom:12px">${esc(text)}</p>
        <form id="clearForm" autocomplete="off" novalidate>
          <label class="muted" for="ownerPw" style="display:block;margin-bottom:6px">Owner approval: enter the password of ${esc(OWNER_EMAIL)}</label>
          <input id="ownerPw" class="pw-in" type="password" autocomplete="off" placeholder="Owner password">
          <p class="otp-msg" id="clearMsg" role="alert"></p>
          <button class="btn ${cls}" id="confirmClear" type="submit" style="width:100%;margin-bottom:8px">${esc(label)}</button>
        </form>
        <button class="btn ghost" data-modal-close style="width:100%">Cancel</button>`);
      const pw = $('#ownerPw'), msg = $('#clearMsg'), go = $('#confirmClear');
      $('#modalCard').onclick = null;
      pw.focus();
      pw.addEventListener('input', () => { msg.textContent = ''; });
      $('#clearForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!pw.value) { msg.textContent = 'Enter the owner password.'; pw.focus(); return; }
        go.disabled = true;
        const { res, tok } = await ownerSignIn(pw.value);
        if (res !== 'ok') {
          go.disabled = false; pw.value = '';
          msg.textContent = res === 'wrong' ? 'That is not the owner password.' : res === 'busy' ? 'Too many attempts. Try again later.' : 'Could not check the password. Check your connection.';
          pw.focus();
          return;
        }
        closeModal();
        await run(tok);
      });
    };

    /* ---------- Daily report recipients: owner only. The reportcfg rules accept writes only from the owner's own sign-in, so the owner token is used directly over REST. ---------- */
    const RCPT_MAX = 10;
    const RCPT_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
    const rcptUrl = () => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(window.LH_FIREBASE.projectId)}/databases/(default)/documents/reportcfg/recipients`;
    const rcptLoad = async (tok) => {
      const r = await fetch(rcptUrl(), { headers: { Authorization: `Bearer ${tok}` } });
      if (r.status === 404) return [];
      if (!r.ok) throw new Error(`load ${r.status}`);
      const f = ((await r.json()).fields || {}).to;
      return ((f && f.arrayValue && f.arrayValue.values) || []).map((v) => String(v.stringValue || '')).filter((s) => RCPT_RE.test(s)).slice(0, RCPT_MAX);
    };
    const rcptSave = async (tok, list) => {
      const r = await fetch(rcptUrl(), {
        method: 'PATCH', headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: { to: { arrayValue: list.length ? { values: list.map((s) => ({ stringValue: s })) } : {} }, ts: { integerValue: String(Date.now()) }, by: { stringValue: OWNER_EMAIL } } })
      });
      if (!r.ok) throw new Error(`save ${r.status}`);
    };
    function openRecipients(tok) {
      let list = []; let loaded = false;
      const commit = async (next, okMsg) => {
        try { await rcptSave(tok, next); list = next; draw(); toast(okMsg, 'ok'); }
        catch (err) { draw('Could not save. Only the owner account can change this list, and the updated Firestore rules must be published.'); }
      };
      function draw(msg = '') {
        openModal(`<h3>Daily report recipients</h3>
          <p class="muted" style="margin-bottom:12px">${esc(OWNER_EMAIL)} always gets the nightly report with the full order list. People added here get the sales summary only (no customer names, phone numbers or addresses). Only the owner can change this list.</p>
          <ul class="rcpt-list" id="rcptList">${loaded ? (list.length ? list.map((e, i) => `<li><span>${esc(e)}</span><button type="button" class="btn ghost sm" data-rcpt-del="${i}" aria-label="Remove ${esc(e)}">Remove</button></li>`).join('') : '<li class="muted">No extra recipients yet.</li>') : '<li class="muted">Loading...</li>'}</ul>
          <form id="rcptForm" autocomplete="off" novalidate class="rcpt-add">
            <input id="rcptIn" class="pw-in" type="email" inputmode="email" maxlength="80" placeholder="name@example.com" aria-label="Email address to add"${loaded ? '' : ' disabled'}>
            <button class="btn primary" type="submit"${loaded ? '' : ' disabled'}>Add</button>
          </form>
          <p class="otp-msg" id="rcptMsg" role="alert">${esc(msg)}</p>
          <button class="btn ghost" data-modal-close style="width:100%">Done</button>`);
        const inp = $('#rcptIn'); if (inp && loaded) inp.focus();
        $('#rcptForm').addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = inp.value.trim().toLowerCase();
          if (!RCPT_RE.test(v) || v.length > 80) { $('#rcptMsg').textContent = 'Enter a valid email address.'; return; }
          if (v === OWNER_EMAIL || list.includes(v)) { $('#rcptMsg').textContent = v === OWNER_EMAIL ? 'The owner already gets the report.' : 'That address is already on the list.'; return; }
          if (list.length >= RCPT_MAX) { $('#rcptMsg').textContent = `You can add up to ${RCPT_MAX} recipients.`; return; }
          await commit([...list, v], `${v} added.`);
        });
        $('#rcptList').addEventListener('click', async (e) => {
          const b = e.target.closest('[data-rcpt-del]'); if (!b) return;
          const gone = list[Number(b.dataset.rcptDel)];
          await commit(list.filter((x) => x !== gone), `${gone} removed.`);
        });
      }
      draw();
      rcptLoad(tok).then((l) => { list = l; loaded = true; draw(); }).catch(() => { loaded = true; draw('Could not load the list. Publish the updated Firestore rules first.'); });
    }
    $('#rcptBtn').addEventListener('click', () => askOwner(
      'Manage report recipients',
      'Only the owner decides who receives the daily sales report. Enter the owner password to continue.',
      'Continue',
      (tok) => openRecipients(tok),
      'primary'
    ));
    $('#clearBoard').addEventListener('click', () => askOwner(
      'Clear the board?',
      'All current orders are removed from every admin device. The nightly email report only covers orders still on the board, so clear it after 23:59. Customers keep their own order history.',
      'Approve and clear everything',
      async (tok) => { try { await ownerClear(tok, false); toast('Board cleared', 'ok'); } catch (err) { toast('Could not clear the board.', 'bad'); } }
    ));
    $('#wipeStore').addEventListener('click', () => askOwner(
      'Clear all old storefront data?',
      'Permanently deletes every order, customer rating, event booking and email record, and empties the saved My orders and bookings lists on customers\' phones the next time they open the shop. The menu and settings are kept. This cannot be undone.',
      'Approve and delete all data',
      async (tok) => {
        try {
          const ts = await ownerClear(tok, true);
          applyWipe(ts);
          await publishEvCfg(evOn());
          toast('Storefront data cleared', 'ok');
        } catch (err) { toast('Could not clear all the data. Try again.', 'bad'); }
      }
    ));
  }
})();
