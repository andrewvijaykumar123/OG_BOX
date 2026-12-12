import { api, auth, can, login, logout } from './api.js';
import { views, onboard } from './views.js';
import './control.js';
import { openAskAyini } from './intel.js';
import { $, $$, html, raw, esc, mount, theme, toggleTheme, setTheme, THEMES, toast, modal, save, seg, closeAllOverlays } from './ui.js';

theme();
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
let installPrompt = null;
const updateInstallBtn = () => {
  const b = $('[data-install]');
  if (b) b.hidden = !installPrompt;
};
addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  updateInstallBtn();
});
addEventListener('appinstalled', () => {
  installPrompt = null;
  updateInstallBtn();
});
export async function triggerInstall() {
  if (!installPrompt) return toast('Use your browser menu to add Ayini to your home screen', 'info');
  installPrompt.prompt();
  const { outcome } = await installPrompt.userChoice;
  if (outcome === 'accepted') installPrompt = null;
  updateInstallBtn();
}
export function openThemePicker() {
  const cur = theme();
  const m = modal(html`<h2>Choose theme</h2><p class="mute">Applies immediately without losing your current work.</p>
    <div class="theme-grid" style="margin-top:14px">${raw(
      THEMES.map(
        (t) => `<button type="button" class="theme-opt ${t.id === cur ? 'on' : ''}" data-pick-theme="${t.id}">
          <span class="swatches">${t.swatches.map((s) => `<i style="background:${s}"></i>`).join('')}</span>
          <span><b>${esc(t.name)}</b><small>${t.mode}</small></span>
        </button>`,
      ).join(''),
    )}</div>
    <div class="acts"><button type="button" class="btn pri" data-done>Done</button></div>`);
  m.el.onclick = (e) => {
    const b = e.target.closest('[data-pick-theme]');
    if (b) {
      setTheme(b.dataset.pickTheme);
      $$('[data-pick-theme]', m.el).forEach((x) => x.classList.toggle('on', x === b));
    }
    if (e.target.closest('[data-done]')) m.close();
  };
}
const app = document.getElementById('app');
const ICONS = {
  overview: '<rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/>',
  live: '<circle cx="12" cy="12" r="3"/><path d="M5 12a7 7 0 0114 0M2 12a10 10 0 0120 0"/>',
  brands: '<path d="M3 21V8l9-5 9 5v13"/><path d="M9 21v-6h6v6"/>',
  menuIntel: '<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="15" r="3"/>',
  finance: '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 000 7h5a3.5 3.5 0 010 7H6"/>',
  growth: '<path d="M3 17l6-6 4 4 8-8"/><path d="M17 7h4v4"/>',
  events: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
  compare: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  alerts: '<path d="M6 8a6 6 0 0112 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 004 0"/>',
  usage: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  billing: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/>',
  comms: '<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/>',
  team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 5a3 3 0 010 6M18 14c2 .6 3.5 2.4 3.5 5"/>',
  audit: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
};
const ALL_NAV = [['overview', 'Overview', 'read'], ['live', 'Live pulse', 'read'], ['brands', 'Brands', 'read'], ['menuIntel', 'Menu intel', 'read'], ['finance', 'Finance & P&L', 'billing'], ['growth', 'Customers', 'read'], ['events', 'Events', 'read'], ['compare', 'Compare', 'read'], ['alerts', 'Alerts', 'read'], ['usage', 'Plans & usage', 'read'], ['billing', 'Billing', 'billing'], ['comms', 'Communications', 'comms'], ['team', 'Team & approvals', 'read'], ['audit', 'Audit log', 'audit'], ['settings', 'Settings', 'read']];
const visibleNav = () => ALL_NAV.filter(([, , perm]) => can(perm)).map(([k, l]) => [k, l]);
const LOGO = `<svg viewBox="0 0 48 48" aria-hidden="true"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#22d3ee"/></linearGradient></defs><path d="M24 3l18 10.5v21L24 45 6 34.5v-21z" fill="url(#lg)"/><path d="M15 33l9-18 9 18M18.5 27h11" fill="none" stroke="#fff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ambient = raw('<div class="aurora" aria-hidden="true"><i></i><i></i><i></i></div><div class="grain" aria-hidden="true"></div>');
let days = Number(sessionStorage.getItem('ayini.days')) || 30;
let cleanup = null;

/* ---------- login ---------- */
function renderLogin() {
  routeSeq++;
  closeAllOverlays();
  cleanup?.();
  cleanup = null;
  mount(app, html`${ambient}<main class="login">
    <section class="hero"><div class="logo" style="padding:0">${raw(LOGO)}<div><b style="font-size:24px">Ayini</b><small>A Cornerstone Tech Product</small></div></div>
      <h1>See every brand. <br>Understand every <em>branch</em>.</h1>
      <p>One platform for restaurant groups: live performance, health scores, anomaly alerts and forecasts across all brands and locations.</p>
      <div class="floaters" aria-hidden="true"><div class="card"><span class="mute" style="font-size:11px">Portfolio Rollups</span><div style="font-size:18px;font-weight:600;margin-top:4px">Live · Multi-branch</div></div>
        <div class="card"><span class="mute" style="font-size:11px">Guardrails &amp; SLA</span><div class="up" style="font-size:18px;font-weight:600;margin-top:4px">Policy-enforced</div></div>
        <div class="card"><span class="mute" style="font-size:11px">Security &amp; Audit</span><div class="up" style="font-size:18px;font-weight:600;margin-top:4px">MFA + Hash Chain</div></div></div>
      <span class="by">Secure operator access</span></section>
    <section class="form"><form class="box" novalidate>
      <h2>Welcome back</h2><p class="mute" style="margin-bottom:22px">Sign in to the Ayini console</p>
      <div class="field"><label for="u">Username</label><input id="u" class="in" name="u" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus></div>
      <div class="field"><label for="p">Password</label><div class="pw-wrap"><input id="p" class="in" type="password" name="p" autocomplete="current-password" required><button type="button" class="pw-toggle" data-pw-toggle aria-label="Show password" aria-pressed="false"><svg viewBox="0 0 24 24"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button></div></div>
      <div class="field" data-mfa hidden><label for="c">Authenticator code</label><input id="c" class="in num" name="c" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
      <p class="err" id="login-err" data-err role="alert"></p>
      <button class="btn pri" style="width:100%;justify-content:center;padding:13px">Sign in</button>
      <p class="mute" style="font-size:11px;margin-top:16px;text-align:center">Sessions end after 30 minutes idle. All activity is audited.</p></form></section></main>`);
  const form = $('form.box');
  $('[data-pw-toggle]', form).onclick = (e) => {
    const btn = e.currentTarget;
    const show = form.p.type === 'password';
    form.p.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  };
  [form.u, form.p, form.c].forEach((inp) => inp.addEventListener('input', () => {
    inp.removeAttribute('aria-invalid');
    inp.removeAttribute('aria-describedby');
  }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const u = form.u.value.trim();
    const p = form.p.value;
    if (!u || !p) {
      $('[data-err]').textContent = 'Enter your username and password.';
      const target = !u ? form.u : form.p;
      target.setAttribute('aria-invalid', 'true');
      target.setAttribute('aria-describedby', 'login-err');
      target.focus();
      return;
    }
    const btn = $('button', form);
    btn.disabled = true;
    $('[data-err]').textContent = '';
    try {
      const r = await login(u, p, form.c.value.trim() || undefined);
      if (r.mfaRequired) {
        $('[data-mfa]').hidden = false;
        form.c.focus();
        $('[data-err]').textContent = 'Enter the code from your authenticator app.';
      } else renderShell();
    } catch (err) {
      $('[data-err]').textContent = err.message;
      form.classList.remove('shake');
      void form.offsetWidth;
      form.classList.add('shake');
      if (!$('[data-mfa]').hidden) form.c.value = '';
      else form.p.value = '';
    } finally {
      btn.disabled = false;
    }
  };
}

/* ---------- shell ---------- */
let netClean = null;
function signOut() {
  routeSeq++;
  closeAllOverlays();
  netClean?.();
  netClean = null;
  logout().finally(() => {
    cleanup?.();
    cleanup = null;
    renderLogin();
  });
}

const rangeQuery = () => {
  const c = sessionStorage.getItem('ayini.customRange');
  if (c) {
    const [from, to] = c.split(':');
    if (from && to) return { qs: `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, label: `${from} to ${to}`, tag: `${from}_${to}` };
  }
  return { qs: `days=${days}`, label: `Last ${days} days`, tag: `${days}d` };
};

function renderShell() {
  const navItems = visibleNav();
  mount(app, html`${ambient}<div class="shell ${localStorage.getItem('ayini.slim') ? 'slim' : ''}">
    <aside class="side"><div class="logo">${raw(LOGO)}<div><b>Ayini</b><small>A Cornerstone Tech Product</small></div></div>
      <nav class="nav" aria-label="Main">${raw(navItems.map(([k, l], i) => `<a href="#/${k}" data-nav="${k}" data-mob="${i < 4 ? '1' : '0'}" aria-label="${l}"><svg viewBox="0 0 24 24">${ICONS[k]}</svg><span>${l}</span>${k === 'alerts' ? '<em class="badge" data-badge hidden></em>' : ''}</a>`).join(''))}${raw(navItems.length > 4 ? '<button type="button" class="nav-more" data-more aria-label="More pages"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg><span>More</span><em class="badge" data-mob-badge hidden></em></button>' : '')}</nav>
      <div class="side-foot"><button class="btn" data-slim><svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg><span>Collapse</span></button></div></aside>
    <main class="main"><div class="offline-bar" data-offline hidden role="status">You are offline. Showing cached views where available; live actions require a connection.</div><header class="top"><div><div class="crumbs" data-crumbs></div><h1 data-title>Overview</h1><div class="mute" data-sub style="font-size:12px"></div></div><span class="sp"></span>
      <div data-range></div>
      <button class="btn" data-ask aria-label="Ask Ayini" title="Ask Ayini AI Co-Pilot">Ask Ayini</button>
      <button class="btn" data-install hidden aria-label="Install app" title="Install Ayini app"><svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>Install</button>
      ${can('export') ? raw('<button class="btn" data-export><svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5 5 5-5M5 21h14"/></svg>Export</button>') : ''}
      <button class="btn icon" data-cmdk aria-label="Search (Ctrl K)" title="Search · Ctrl K"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg></button>
      <button class="btn icon" data-theme-btn aria-label="Choose theme" title="Choose theme"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/></svg></button></header>
      <div data-view></div></main></div>`);
  netClean?.();
  const syncNet = () => { const ob = $('[data-offline]'); if (ob) ob.hidden = navigator.onLine !== false; };
  syncNet();
  addEventListener('online', syncNet);
  addEventListener('offline', syncNet);
  netClean = () => { removeEventListener('online', syncNet); removeEventListener('offline', syncNet); };
  seg($('[data-range]'), [['7', '7D'], ['30', '30D'], ['90', '90D'], ['365', '12M'], ['custom', 'Custom']], sessionStorage.getItem('ayini.customRange') ? 'custom' : String(days), (v, confirmRange) => {
    if (v === 'custom') {
      const prevRange = (sessionStorage.getItem('ayini.customRange') || '').split(':');
      const todayIso = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
      const m = modal(html`<h2>Custom date range</h2><form data-f style="margin-top:12px"><div class="grid g-2"><div class="field"><label for="dr-f">From</label><input id="dr-f" class="in" type="date" name="from" max="${todayIso}" value="${esc(prevRange[0] || '')}" required></div><div class="field"><label for="dr-t">To</label><input id="dr-t" class="in" type="date" name="to" max="${todayIso}" value="${esc(prevRange[1] || todayIso)}" required></div></div><p class="err" data-dr-err role="alert"></p><div class="acts"><button type="button" class="btn" data-x>Cancel</button><button class="btn pri">Apply</button></div></form>`);
      $('[data-x]', m.el).onclick = m.close;
      $('[data-f]', m.el).onsubmit = (e) => {
        e.preventDefault();
        const from = e.target.from.value;
        const to = e.target.to.value;
        if (!from || !to || from > to) {
          $('[data-dr-err]', m.el).textContent = 'Start date must be on or before end date.';
          return;
        }
        sessionStorage.setItem('ayini.customRange', `${from}:${to}`);
        confirmRange();
        m.close();
        route();
      };
      return false;
    }
    sessionStorage.removeItem('ayini.customRange');
    days = Number(v);
    sessionStorage.setItem('ayini.days', v);
    route();
  });
  $('[data-ask]')?.addEventListener('click', () => openAskAyini(days));
  $('[data-theme-btn]').onclick = openThemePicker;
  $('[data-install]').onclick = triggerInstall;
  updateInstallBtn();
  $('[data-slim]').onclick = () => {
    const s = $('.shell');
    s.classList.toggle('slim');
    s.classList.contains('slim') ? localStorage.setItem('ayini.slim', '1') : localStorage.removeItem('ayini.slim');
  };
  $('[data-cmdk]').onclick = palette;
  $('[data-export]')?.addEventListener('click', exportMenu);
  $('[data-more]')?.addEventListener('click', () => {
    const rest = navItems.slice(4);
    const m = modal(html`<h2>More pages</h2><div class="grid g-2" style="margin-top:14px">${raw(rest.map(([k, l]) => `<a class="btn" href="#/${k}" data-mnav style="justify-content:flex-start"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8">${ICONS[k]}</svg>${esc(l)}</a>`).join(''))}</div><div class="acts"><button type="button" class="btn" data-done>Close</button></div>`);
    m.el.onclick = (e) => { if (e.target.closest('[data-mnav],[data-done]')) m.close(); };
  });
  refreshAlertBadge();
  if (!location.hash) history.replaceState(null, '', '#/overview');
  route();
}

export function refreshAlertBadge() {
  api('/alerts')
    .then((r) => {
      const n = r.alerts.length;
      [$('[data-badge]'), $('[data-mob-badge]')].forEach((b) => {
        if (!b) return;
        b.hidden = !n;
        b.textContent = n || '';
      });
    })
    .catch(() => {});
}

let routeSeq = 0;
async function route() {
  const view = $('[data-view]');
  if (!view) return;
  closeAllOverlays();
  const seq = ++routeSeq;
  cleanup?.();
  cleanup = null;
  const cleanups = [];
  const onClean = (fn) => typeof fn === 'function' && cleanups.push(fn);
  cleanup = () => { while (cleanups.length) try { cleanups.pop()(); } catch {} };
  const [path, qs = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, ...params] = path.split('/').filter(Boolean);
  const key = name === 'brands' ? (params.length === 0 ? 'brands' : params.length === 1 ? 'brand' : params[1] === 'control' ? 'control' : 'branch') : name || 'overview';
  const ROUTE_PERM = { billing: 'billing', finance: 'billing', comms: 'comms', audit: 'audit', control: 'read' };
  const fn = views[key];
  let activeMobHidden = false;
  $$('[data-nav]').forEach((a) => {
    const on = a.dataset.nav === (name || 'overview');
    a.classList.toggle('on', on);
    if (on) {
      a.setAttribute('aria-current', 'page');
      if (a.dataset.mob === '0') activeMobHidden = true;
    } else a.removeAttribute('aria-current');
  });
  $('[data-more]')?.classList.toggle('on', activeMobHidden);
  $('[data-range]').style.display = ['live', 'events', 'alerts', 'audit', 'settings', 'usage', 'control', 'billing', 'comms', 'team'].includes(key) ? 'none' : '';
  if (!fn || (ROUTE_PERM[key] && !can(ROUTE_PERM[key]))) {
    history.replaceState(null, '', '#/overview');
    return route();
  }
  const setTitle = (t, sub = '', crumbs = []) => {
    if (seq !== routeSeq) return;
    $('[data-title]').textContent = t;
    $('[data-sub]').textContent = sub;
    $('[data-crumbs]').innerHTML = crumbs.map(([l, h]) => `<a href="${esc(h)}">${esc(l)}</a><span>/</span>`).join('');
    document.title = `${t} · Ayini`;
  };
  view.replaceChildren();
  const root = document.createElement('div');
  view.append(root);
  window.scrollTo({ top: 0 });
  try {
    const ret = await fn({
      root,
      days,
      params,
      query: new URLSearchParams(qs),
      setTitle,
      mfa: auth.mfa,
      rerender: route,
      toggleTheme,
      openThemePicker,
      triggerInstall,
      hasInstall: () => !!installPrompt,
      refreshAlertBadge,
      onClean,
      isStale: () => seq !== routeSeq,
      signOut,
    });
    onClean(ret);
    if (seq !== routeSeq) cleanup?.();
  } catch (e) {
    if (seq !== routeSeq || e.status === 401) return;
    mount(root, html`<div class="card" style="max-width:520px"><h3>Something went wrong</h3><p>${e.message}</p><button class="btn pri" data-retry style="margin-top:12px">Try again</button></div>`);
    $('[data-retry]', root).onclick = route;
  }
}

/* ---------- command palette, export, shortcuts ---------- */
async function palette() {
  let brands = [];
  try {
    brands = (await api('/brands')).brands;
  } catch {
    /* navigation still works */
  }
  const items = [
    ...visibleNav().map(([k, l]) => ({ l: `Go to ${l}`, go: () => (location.hash = `/${k}`) })),
    ...brands.map((b) => ({ l: `Brand · ${b.name}`, go: () => (location.hash = `/brands/${b.id}`) })),
    ...(can('control') ? brands.map((b) => ({ l: `Control centre · ${b.name}`, go: () => (location.hash = `/brands/${b.id}/control`) })) : []),
    ...(can('onboard') ? [{ l: 'Onboard a new brand', go: () => onboard(auth.mfa, route) }] : []),
    { l: 'Ask Ayini (AI Co-Pilot)', go: () => openAskAyini(days) },
    { l: 'Choose theme', go: openThemePicker },
    { l: 'Toggle light / dark theme', go: toggleTheme },
    ...(can('export') ? [{ l: 'Export branches (CSV)', go: () => download('branches') }] : []),
    { l: 'Print / save as PDF', go: () => print() },
    { l: 'Sign out', go: signOut },
  ];
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  scrim.innerHTML = '<div class="cmdk" role="dialog" aria-modal="true" aria-label="Command palette"><input placeholder="Search brands, pages and actions…" aria-label="Search" aria-autocomplete="list" aria-controls="cmdk-list"><ul id="cmdk-list" role="listbox"></ul></div>';
  document.body.append(scrim);
  const prev = document.activeElement;
  const input = $('input', scrim), ul = $('ul', scrim);
  let sel = 0, shown = items;
  const paint = () => {
    shown = items.filter((i) => i.l.toLowerCase().includes(input.value.toLowerCase())).slice(0, 12);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    ul.innerHTML = shown.map((i, n) => `<li role="option" aria-selected="${n === sel}" class="${n === sel ? 'on' : ''}" data-n="${n}">${esc(i.l)}</li>`).join('') || '<li role="option" aria-disabled="true">No matches</li>';
  };
  const onDocKey = (e) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'Tab') { e.preventDefault(); input.focus(); }
  };
  const close = () => {
    removeEventListener('keydown', onDocKey);
    scrim.remove();
    prev?.focus?.();
  };
  addEventListener('keydown', onDocKey);
  const run = (n) => {
    const i = shown[n];
    close();
    i?.go();
  };
  input.oninput = () => { sel = 0; paint(); };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown') { sel = Math.min(shown.length - 1, sel + 1); paint(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); paint(); e.preventDefault(); }
    else if (e.key === 'Enter') run(sel);
  };
  ul.onclick = (e) => {
    const li = e.target.closest('li[data-n]');
    if (li) run(Number(li.dataset.n));
  };
  scrim.onpointerdown = (e) => e.target === scrim && close();
  paint();
  input.focus();
}

async function download(what) {
  const rq = rangeQuery();
  try {
    save(await api(`/export/${what}.csv?${rq.qs}`, { fresh: true }), `ayini-${what}-${rq.tag}.csv`);
    toast('Export downloaded', 'ok');
  } catch (e) {
    toast(e.message, 'bad');
  }
}
function exportMenu() {
  const rq = rangeQuery();
  const m = modal(html`<h2>Export</h2><p class="mute">${rq.label}. CSV opens in Excel and Google Sheets.</p><div class="grid" style="margin-top:14px">
    <button class="btn" data-e="brands">Brands summary (CSV)</button><button class="btn" data-e="branches">Branch performance (CSV)</button><button class="btn" data-e="daily">Daily portfolio sales (CSV)</button><button class="btn pri" data-e="pdf">Print / save current view as PDF</button></div>`);
  m.el.onclick = (e) => {
    const b = e.target.closest('[data-e]');
    if (!b) return;
    m.close();
    if (b.dataset.e === 'pdf') setTimeout(() => print(), 250);
    else download(b.dataset.e);
  };
}
let g = 0;
addEventListener('keydown', (e) => {
  if (!auth.on || e.target.matches('input,select,textarea')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || $('.scrim')) return;
  if (e.key === 'g') {
    g = Date.now();
    return;
  }
  const to = { o: 'overview', b: 'brands', a: 'alerts', c: 'compare', u: 'usage' }[e.key];
  if (to && Date.now() - g < 1200) location.hash = `/${to}`;
});
addEventListener('hashchange', () => $('[data-view]') && route());
addEventListener('ayini:logout', () => {
  netClean?.();
  netClean = null;
  toast('Session ended. Please sign in again.', 'bad');
  renderLogin();
});
setInterval(() => {
  if ($('[data-view]') && !auth.on) {
    signOut();
    toast('Signed out after inactivity', 'bad');
  }
}, 30_000);

auth.on ? renderShell() : renderLogin();
