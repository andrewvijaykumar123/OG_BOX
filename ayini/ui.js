import { PALETTE } from './charts.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
class Raw {
  constructor(s) {
    this.s = s;
  }
}
export const raw = (s) => new Raw(s);
/** Tagged template that escapes every interpolation unless it is wrapped in raw() (or an array of raw parts). */
export const html = (strings, ...vals) =>
  new Raw(
    strings.reduce((out, s, i) => {
      const v = vals[i - 1];
      const part = v instanceof Raw ? v.s : Array.isArray(v) ? v.map((x) => (x instanceof Raw ? x.s : esc(x))).join('') : esc(v);
      return out + part + s;
    }),
  );
export const str = (r) => (r instanceof Raw ? r.s : String(r));
export const mount = (el, r) => {
  el.innerHTML = str(r);
  return el;
};

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* formatting: money arrives in paise, rates in basis points */
export const inr = (p) => {
  const r = p / 100, a = Math.abs(r);
  if (a >= 1e7) return `₹${(r / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(r / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `₹${(r / 1e3).toFixed(1)}k`;
  return `₹${Math.round(r)}`;
};
export const inrFull = (p) => `₹${Math.round(p / 100).toLocaleString('en-IN')}`;
export const num = (n) => Math.round(n).toLocaleString('en-IN');
export const pct = (bps, d = 1) => (bps === null || bps === undefined ? '—' : `${(bps / 100).toFixed(d)}%`);
export const delta = (bps) => {
  if (bps === null || bps === undefined) return html`<span class="d mute">new</span>`;
  const up = bps >= 0;
  return html`<span class="d ${up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${Math.abs(bps / 100).toFixed(1)}%</span>`;
};
export const dateLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const initials = (n) =>
  String(n ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase() || '?';
export const colorOf = (key) => {
  let h = 0;
  for (const c of String(key)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
export const CHANNEL = { dine: 'Dine-in', take: 'Takeaway', deliver: 'Delivery', qr: 'QR order' };
export const METHOD = { upi_qr: 'UPI QR', upi: 'UPI online', card: 'Card', cash: 'Cash', cod: 'Cash on delivery', counter: 'Pay at counter' };

/** Animated number. `fmt` renders the value; respects reduced motion. */
export function countUp(el, to, fmt = num, dur = 1100) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !isFinite(to)) {
    el.textContent = fmt(to);
    return;
  }
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / dur);
    el.textContent = fmt(to * (1 - Math.pow(1 - k, 4)));
    if (k < 1) requestAnimationFrame(step);
    else el.textContent = fmt(to);
  };
  requestAnimationFrame(step);
}

/** Reveal-on-scroll for `.rise` blocks and spotlight hover for cards. */
export function wireFx(root) {
  $$('.card', root).forEach((c) =>
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      c.style.setProperty('--mx', `${e.clientX - r.left}px`);
    }),
  );
  $$('[data-count]', root).forEach((el) => countUp(el, Number(el.dataset.count), FORMATS[el.dataset.fmt] ?? num));
}
const FORMATS = { inr, inrFull, num, pct, dec1: (n) => n.toFixed(1) };

export function toast(msg, kind = '') {
  let box = $('.toasts');
  if (!box) document.body.append((box = Object.assign(document.createElement('div'), { className: 'toasts', role: 'status' })));
  const t = Object.assign(document.createElement('div'), { className: `toast ${kind}`, textContent: msg });
  box.append(t);
  setTimeout(() => t.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], { duration: 300 }).finished.then(() => t.remove()).catch(() => t.remove()), 4200);
}

const activeOverlays = [];
export function closeAllOverlays() {
  while (activeOverlays.length) activeOverlays[activeOverlays.length - 1]();
}

export function modal(content, { wide = false } = {}) {
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  scrim.innerHTML = `<div class="modal" role="dialog" aria-modal="true" tabindex="-1" ${wide ? 'style="width:min(820px,100%)"' : ''}>${str(content)}</div>`;
  const dlg = $('.modal', scrim);
  const h = $('h2, h3', dlg);
  if (h) {
    if (!h.id) h.id = `dlg-${Math.random().toString(36).slice(2, 8)}`;
    dlg.setAttribute('aria-labelledby', h.id);
  }
  const prev = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    const idx = activeOverlays.indexOf(close);
    if (idx !== -1) activeOverlays.splice(idx, 1);
    scrim.remove();
    removeEventListener('keydown', onKey);
    prev?.focus?.();
  };
  activeOverlays.push(close);
  const onKey = (e) => {
    if (activeOverlays[activeOverlays.length - 1] !== close) return;
    if (e.key === 'Escape') return close();
    if (e.key !== 'Tab') return;
    const focusables = $$('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])', scrim);
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  addEventListener('keydown', onKey);
  scrim.addEventListener('pointerdown', (e) => e.target === scrim && close());
  document.body.append(scrim);
  ($('input:not([type="hidden"]),select,textarea', scrim) || dlg)?.focus();
  return { el: dlg, close };
}

/** Step-up confirmation (password, plus TOTP when the account has MFA). Resolves with the confirm object or null. */
export function confirmDialog({ title, body, mfa, danger = false, action = 'Confirm' }) {
  return new Promise((resolve) => {
    const m = modal(html`<h2>${title}</h2><p class="mute">${body}</p>
      <form class="cf" style="margin-top:16px" autocomplete="off">
        <div class="field"><label for="cp">Confirm with your password</label><input id="cp" class="in" type="password" autocomplete="current-password" required></div>
        ${mfa ? raw('<div class="field"><label for="cc">Authenticator code</label><input id="cc" class="in num" inputmode="numeric" maxlength="6" pattern="\\d{6}"></div>') : ''}
        <div class="acts"><button type="button" class="btn" data-x>Cancel</button><button class="btn ${danger ? 'bad' : 'pri'}">${action}</button></div>
      </form>`);
    let done = false;
    const fin = (v) => { if (!done) { done = true; m.close(); resolve(v); } };
    $('[data-x]', m.el).onclick = () => fin(null);
    $('form', m.el).onsubmit = (e) => {
      e.preventDefault();
      fin({ password: $('#cp', m.el).value, code: $('#cc', m.el)?.value || undefined });
    };
    new MutationObserver((_, o) => { if (!document.body.contains(m.el)) { o.disconnect(); fin(null); } }).observe(document.body, { childList: true });
  });
}

export const THEMES = [
  { id: 'dark', name: 'Ayini Midnight', mode: 'dark', bg: '#05060c', swatches: ['#05060c', '#7c5cff', '#22d3ee'] },
  { id: 'light', name: 'Ayini Daylight', mode: 'light', bg: '#f3f4fb', swatches: ['#f3f4fb', '#7c5cff', '#0891b2'] },
  { id: 'obsidian', name: 'Obsidian Gold', mode: 'dark', bg: '#07060b', swatches: ['#07060b', '#e5b84b', '#34d399'] },
  { id: 'nord', name: 'Nordic Slate', mode: 'dark', bg: '#0b1120', swatches: ['#0b1120', '#38bdf8', '#818cf8'] },
  { id: 'emerald', name: 'Emerald Dusk', mode: 'dark', bg: '#050e0b', swatches: ['#050e0b', '#34d399', '#fbbf24'] },
  { id: 'ivory', name: 'Warm Ivory', mode: 'light', bg: '#f7f4ee', swatches: ['#f7f4ee', '#d95d39', '#2f7d5b'] },
];

function syncThemeMeta(id) {
  const t = THEMES.find((x) => x.id === id) ?? THEMES[0];
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t.bg);
}

export function theme() {
  const saved = localStorage.getItem('ayini.theme');
  const t = THEMES.some((x) => x.id === saved) ? saved : 'dark';
  document.documentElement.dataset.theme = t;
  syncThemeMeta(t);
  return t;
}

export function setTheme(id) {
  const t = THEMES.some((x) => x.id === id) ? id : 'dark';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('ayini.theme', t);
  syncThemeMeta(t);
  dispatchEvent(new CustomEvent('ayini:theme', { detail: t }));
  return t;
}

export function toggleTheme() {
  const cur = THEMES.find((x) => x.id === document.documentElement.dataset.theme) ?? THEMES[0];
  setTheme(cur.mode === 'light' ? 'dark' : 'light');
}

/** Download a Blob from the API. */
export function save(blob, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Segmented control with a sliding pill. */
export function seg(el, options, value, onPick) {
  el.classList.add('seg');
  el.innerHTML = `<span class="pill"></span>${options.map(([v, l]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${v === value ? 'true' : 'false'}" class="${v === value ? 'on' : ''}">${esc(l)}</button>`).join('')}`;
  let ro = null;
  const place = () => {
    if (!el.isConnected) { ro?.disconnect(); return; }
    const on = $('button.on', el);
    const pill = $('.pill', el);
    if (on && pill) { pill.style.left = `${on.offsetLeft}px`; pill.style.width = `${on.offsetWidth}px`; }
  };
  requestAnimationFrame(place);
  document.fonts?.ready?.then(place).catch(() => {});
  if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(place); ro.observe(el); }
  const set = (v) => {
    $$('button', el).forEach((x) => {
      const on = x.dataset.v === v;
      x.classList.toggle('on', on);
      x.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    place();
  };
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (onPick(b.dataset.v, () => set(b.dataset.v)) === false) return;
    set(b.dataset.v);
  };
  return () => ro?.disconnect();
}
