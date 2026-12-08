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
export const initials = (n) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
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
  setTimeout(() => t.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(10px)' }], { duration: 300 }).finished.then(() => t.remove()), 4200);
}

export function modal(content, { wide = false } = {}) {
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  scrim.innerHTML = `<div class="modal" role="dialog" aria-modal="true" ${wide ? 'style="width:min(820px,100%)"' : ''}>${str(content)}</div>`;
  const prev = document.activeElement;
  const close = () => {
    scrim.remove();
    removeEventListener('keydown', onKey);
    prev?.focus?.();
  };
  const onKey = (e) => e.key === 'Escape' && close();
  addEventListener('keydown', onKey);
  scrim.addEventListener('pointerdown', (e) => e.target === scrim && close());
  document.body.append(scrim);
  $('input,select,button',  scrim)?.focus();
  return { el: $('.modal', scrim), close };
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

export function theme() {
  const saved = localStorage.getItem('ayini.theme');
  const t = saved ?? 'dark';
  document.documentElement.dataset.theme = t;
  return t;
}
export function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('ayini.theme', t);
  dispatchEvent(new Event('ayini:theme'));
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
  el.innerHTML = `<span class="pill"></span>${options.map(([v, l]) => `<button data-v="${esc(v)}" class="${v === value ? 'on' : ''}">${esc(l)}</button>`).join('')}`;
  const place = () => {
    const on = $('button.on', el);
    const pill = $('.pill', el);
    if (on) { pill.style.left = `${on.offsetLeft}px`; pill.style.width = `${on.offsetWidth}px`; }
  };
  requestAnimationFrame(place);
  el.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    $$('button', el).forEach((x) => x.classList.toggle('on', x === b));
    place();
    onPick(b.dataset.v);
  };
}
