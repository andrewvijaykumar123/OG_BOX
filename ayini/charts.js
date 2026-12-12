/* Dependency-free SVG charts with entrance animation, hover tooltips and responsive sizing. */
import { esc } from './ui.js';
export const PALETTE = ['#7c5cff', '#22d3ee', '#ffb454', '#f472b6', '#34d399', '#60a5fa', '#fb7185', '#a3e635'];
let uid = 0;
const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Monotone cubic path through points [[x,y]...] (no overshoot between samples). */
function smooth(pts) {
  const n = pts.length;
  if (n < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : '';
  const dx = [], m = [], t = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    m[i] = (pts[i + 1][1] - pts[i][1]) / (dx[i] || 1);
  }
  t[0] = m[0];
  t[n - 1] = m[n - 2];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += `C${pts[i][0] + h},${pts[i][1] + t[i] * h} ${pts[i + 1][0] - h},${pts[i + 1][1] - t[i + 1] * h} ${pts[i + 1][0]},${pts[i + 1][1]}`;
  }
  return d;
}

const nice = (max) => {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  const f = max / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
};

/**
 * @param {HTMLElement} el
 * @param {{ labels: string[], series: {name:string,color:string,values:(number|null)[],area?:boolean,dash?:boolean,lo?:number[],hi?:number[]}[],
 *   fmt:(n:number)=>string, axisFmt?:(n:number)=>string, height?:number, xFmt?:(l:string)=>string }} o
 */
export function lineChart(el, o) {
  const height = o.height ?? 280;
  const id = `lc${++uid}`;
  const draw = () => {
    const W = el.clientWidth || 600;
    const all = o.series.flatMap((s) => [...s.values, ...(s.hi ?? [])]).filter((v) => v !== null && v !== undefined);
    const max = nice(Math.max(1, ...all) * 1.05);
    const ax = o.axisFmt ?? o.fmt;
    const maxLbl = Math.max(...[0, 1, 2, 3, 4].map((i) => String(ax(max * (1 - i / 4))).length));
    const m = { l: Math.max(52, Math.min(92, maxLbl * 7 + 16)), r: 12, t: 12, b: 26 };
    const iw = W - m.l - m.r, ih = height - m.t - m.b;
    const n = o.labels.length;
    const X = (i) => m.l + (n <= 1 ? iw / 2 : (i * iw) / (n - 1));
    const Y = (v) => m.t + ih - (v / max) * ih;
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const y = m.t + (ih * i) / 4;
      g += `<line class="grid-l" x1="${m.l}" x2="${W - m.r}" y1="${y}" y2="${y}"/><text x="${m.l - 8}" y="${y + 4}" text-anchor="end">${esc(String(ax(max * (1 - i / 4))))}</text>`;
    }
    const ticks = Math.min(6, n);
    for (let k = 0; k < ticks; k++) {
      const i = Math.round((k * (n - 1)) / Math.max(1, ticks - 1));
      g += `<text x="${X(i)}" y="${height - 6}" text-anchor="${k === 0 ? 'start' : k === ticks - 1 ? 'end' : 'middle'}">${esc(String((o.xFmt ?? ((l) => l.slice(5)))(o.labels[i])))}</text>`;
    }
    let s = '';
    o.series.forEach((se, si) => {
      const pts = se.values.map((v, i) => (v === null || v === undefined ? null : [X(i), Y(v)])).filter(Boolean);
      if (!pts.length) return;
      const d = smooth(pts);
      if (se.lo?.length && se.hi?.length) {
        const first = se.values.findIndex((v) => v !== null && v !== undefined);
        if (first >= 0) {
          const up = se.hi.map((v, i) => [X(i + first), Y(v)]);
          const dn = se.lo.map((v, i) => [X(i + first), Y(v)]).reverse();
          s += `<path d="${smooth(up)}L${dn[0][0]},${dn[0][1]}${smooth(dn).replace('M', 'L')}Z" fill="${se.color}" opacity=".14"/>`;
        }
      }
      if (se.area)
        s += `<defs><linearGradient id="${id}g${si}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${se.color}" stop-opacity=".42"/><stop offset="1" stop-color="${se.color}" stop-opacity="0"/></linearGradient></defs><path d="${d}L${pts.at(-1)[0]},${m.t + ih}L${pts[0][0]},${m.t + ih}Z" fill="url(#${id}g${si})" class="ar"/>`;
      s += `<path class="ln${se.dash ? ' ds' : ''}" d="${d}" fill="none" stroke="${se.color}" stroke-width="${se.dash ? 1.8 : 2.6}" stroke-linecap="round"${se.dash ? ' stroke-dasharray="5 6" opacity=".85"' : ''}/>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${height}" height="${height}" style="touch-action:pan-y" role="img" aria-label="${esc(o.series.map((x) => x.name).join(', '))} trend">${g}${s}<line class="cur" y1="${m.t}" y2="${m.t + ih}" stroke="var(--line-2)" opacity="0"/><g class="dots"></g></svg><div class="tip"></div>`;
    const svg = el.querySelector('svg');
    if (!reduce()) {
      svg.querySelectorAll('.ln:not(.ds)').forEach((p) => {
        const L = p.getTotalLength();
        p.style.strokeDasharray = L;
        p.style.strokeDashoffset = L;
        p.getBoundingClientRect();
        p.style.transition = 'stroke-dashoffset 1.4s cubic-bezier(.2,.8,.2,1)';
        p.style.strokeDashoffset = 0;
      });
      svg.querySelectorAll('.ar').forEach((a) => {
        a.style.opacity = 0;
        a.style.transition = 'opacity 1.4s .3s';
        requestAnimationFrame(() => (a.style.opacity = 1));
      });
    }
    const tip = el.querySelector('.tip');
    const cur = svg.querySelector('.cur');
    const dots = svg.querySelector('.dots');
    const onMove = (ev) => {
      if (!n) return;
      const r = svg.getBoundingClientRect();
      if (!r.width) return;
      const px = ((ev.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
      const live = o.series.filter((x) => x.values[i] !== null && x.values[i] !== undefined);
      cur.setAttribute('x1', X(i));
      cur.setAttribute('x2', X(i));
      cur.setAttribute('opacity', 1);
      dots.innerHTML = live.map((x) => `<circle cx="${X(i)}" cy="${Y(x.values[i])}" r="5" fill="${x.color}" stroke="var(--bg)" stroke-width="2"/>`).join('');
      const lbl = o.xFmt ? o.xFmt(o.labels[i]) : o.labels[i];
      tip.innerHTML = `<b>${esc(lbl)}</b>${live.map((x) => `<div><span><i style="background:${esc(x.color)}"></i>${esc(x.name)}</span><span class="num">${esc(o.fmt(x.values[i]))}</span></div>`).join('')}`;
      tip.classList.add('on');
      tip.style.left = `${Math.max(0, Math.min(r.width - tip.offsetWidth, (X(i) / W) * r.width + 14))}px`;
      tip.style.top = '8px';
    };
    svg.addEventListener('pointermove', onMove);
    svg.addEventListener('pointerdown', onMove);
    svg.addEventListener('pointerleave', () => {
      cur.setAttribute('opacity', 0);
      dots.innerHTML = '';
      tip.classList.remove('on');
    });
  };
  el.classList.add('chart');
  draw();
  let w = el.clientWidth;
  const ro = new ResizeObserver(() => {
    if (Math.abs(el.clientWidth - w) > 8) {
      w = el.clientWidth;
      draw();
    }
  });
  ro.observe(el);
  return () => ro.disconnect();
}

/** Inline sparkline markup. */
export function spark(values, color = '#7c5cff', { w = 120, h = 40, area = true } = {}) {
  if (!values?.length) return '';
  const max = Math.max(...values, 1), min = Math.min(...values, 0);
  const pts = values.map((v, i) => [(i * w) / Math.max(1, values.length - 1), h - 3 - ((v - min) / (max - min || 1)) * (h - 8)]);
  const d = smooth(pts);
  const id = `sp${++uid}`;
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" width="100%" height="${h}" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".35"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>${area ? `<path d="${d}L${w},${h}L0,${h}Z" fill="url(#${id})"/>` : ''}<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" vector-effect="non-scaling-stroke" pathLength="1" stroke-dasharray="1" stroke-dashoffset="0"><animate attributeName="stroke-dashoffset" from="1" to="0" dur="1.2s" fill="freeze"/></path></svg>`;
}

/** Animated donut. items: [{label,value,color}] */
export function donut(el, { items, center, fmt }) {
  const total = items.reduce((a, b) => a + b.value, 0) || 1;
  const R = 70, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = items
    .map((it) => {
      const len = (it.value / total) * C;
      const a = `<circle class="arc" r="${R}" cx="90" cy="90" fill="none" stroke="${it.color}" stroke-width="22" stroke-dasharray="${Math.max(0, len - 3)} ${C}" stroke-dashoffset="${-off}"/>`;
      off += len;
      return a;
    })
    .join('');
  el.innerHTML = `<div style="display:flex;gap:22px;align-items:center;flex-wrap:wrap;justify-content:center"><div style="position:relative;width:180px;height:180px"><svg role="img" aria-label="${esc(center.label || 'Breakdown chart')}" viewBox="0 0 180 180" width="180" height="180" style="transform:rotate(-90deg)"><circle r="${R}" cx="90" cy="90" fill="none" stroke="var(--line)" stroke-width="22"/>${arcs}</svg><div style="position:absolute;inset:0;display:grid;place-content:center;text-align:center"><b class="num" style="font-size:22px">${esc(center.value)}</b><span class="mute" style="font-size:11px">${esc(center.label)}</span></div></div><div class="legend" style="flex-direction:column;gap:8px;min-width:150px">${items.map((it) => `<span><i style="background:${esc(it.color)}"></i>${esc(it.label)}<b class="num" style="margin-left:auto;color:var(--text);padding-left:14px">${esc(fmt(it.value, total))}</b></span>`).join('')}</div></div>`;
  if (!reduce())
    el.querySelectorAll('.arc').forEach((c, i) => {
      const da = c.getAttribute('stroke-dasharray');
      c.style.transition = `stroke-dasharray .9s ${i * 90}ms cubic-bezier(.2,.8,.2,1)`;
      c.setAttribute('stroke-dasharray', `0 ${C}`);
      requestAnimationFrame(() => requestAnimationFrame(() => c.setAttribute('stroke-dasharray', da)));
    });
}

/** Weekday x hour heat map. matrix[7][24] indexed Sunday-first; displayed Monday-first. */
export function heatmap(el, matrix, { color } = {}) {
  const c = color || getComputedStyle(document.documentElement).getPropertyValue('--heat-rgb').trim() || '124,92,255';
  const max = Math.max(1, ...matrix.flat());
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const order = [1, 2, 3, 4, 5, 6, 0];
  let h = '<div></div>' + Array.from({ length: 24 }, (_, i) => `<div class="h">${i % 3 === 0 ? i : ''}</div>`).join('');
  order.forEach((wk, r) => {
    h += `<div class="d">${days[r]}</div>`;
    matrix[wk].forEach((v, hr) => {
      const a = v / max;
      const lbl = `${days[r]} ${hr}:00 · ${v.toLocaleString('en-IN')} orders`;
      h += `<div class="c" tabindex="0" role="button" aria-label="${esc(lbl)}" title="${esc(lbl)}" style="background:rgba(${c},${v ? 0.1 + a * 0.9 : 0.04})"></div>`;
    });
  });
  el.innerHTML = `<div class="scroll" tabindex="0" role="region" aria-label="Busiest hours heatmap"><div class="heat">${h}</div></div>`;
  if (!reduce()) el.querySelectorAll('.c').forEach((cEl, i) => cEl.animate([{ opacity: 0, transform: 'scale(.4)' }, { opacity: 1, transform: 'none' }], { duration: 500, delay: i * 5, fill: 'backwards', easing: 'cubic-bezier(.2,.8,.2,1)' }));
}

/** Radar of 0..1 axes. */
export function radar(el, axes, color = '#7c5cff') {
  const S = 240, c = S / 2, R = 78, n = axes.length;
  const P = (i, v) => [c + Math.sin((i * 2 * Math.PI) / n) * R * v, c - Math.cos((i * 2 * Math.PI) / n) * R * v];
  const poly = (v) => axes.map((a, i) => P(i, v ?? a.value).join(',')).join(' ');
  const rings = [0.25, 0.5, 0.75, 1].map((v) => `<polygon points="${poly(v)}" fill="none" stroke="var(--line)"/>`).join('');
  const labels = axes.map((a, i) => { const [x, y] = P(i, 1.3); return `<text x="${x}" y="${y + 4}" text-anchor="middle" style="font-size:11px">${esc(a.label)}</text>`; }).join('');
  el.innerHTML = `<svg class="chart" role="img" aria-label="Branch health breakdown radar" viewBox="0 0 ${S} ${S}" width="100%" style="max-width:320px;margin:auto;display:block;overflow:visible">${rings}${axes.map((_, i) => `<line x1="${c}" y1="${c}" x2="${P(i, 1)[0]}" y2="${P(i, 1)[1]}" stroke="var(--line)"/>`).join('')}<polygon class="rd" points="${poly()}" fill="${color}" fill-opacity=".3" stroke="${color}" stroke-width="2"/>${labels}</svg>`;
  const pg = el.querySelector('.rd');
  if (!reduce()) { pg.style.transformOrigin = 'center'; pg.style.transformBox = 'fill-box'; pg.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 900, easing: 'cubic-bezier(.34,1.56,.64,1)' }); }
}

/** Branch constellation on a lat/lng plane. branches: [{name,brand,lat,lng,net,color,onClick}] */
export function bubbleMap(el, branches, { fmt }) {
  const pts = branches.filter((b) => b.lat !== null && b.lat !== undefined);
  if (!pts.length) { el.innerHTML = '<p class="mute" style="padding:30px">No branch locations yet.</p>'; return () => {}; }
  const render = () => {
    const W = el.clientWidth || 600, H = el.clientHeight || 340, pad = 44;
    const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
    const spanLat = Math.max(...lats) - Math.min(...lats);
    const spanLng = Math.max(...lngs) - Math.min(...lngs);
    const padLat = pts.length === 1 ? 0.6 : Math.max(0.04, spanLat * 0.25);
    const padLng = pts.length === 1 ? 0.6 : Math.max(0.04, spanLng * 0.25);
    const [la0, la1] = [Math.min(...lats) - padLat, Math.max(...lats) + padLat], [lo0, lo1] = [Math.min(...lngs) - padLng, Math.max(...lngs) + padLng];
    const k = Math.min((W - pad * 2) / (lo1 - lo0), (H - pad * 2) / (la1 - la0));
    const X = (lng) => W / 2 + (lng - (lo0 + lo1) / 2) * k, Y = (lat) => H / 2 - (lat - (la0 + la1) / 2) * k;
    const max = Math.max(...pts.map((p) => Math.max(0, p.net)), 1);
    let g = '';
    for (let i = 1; i < 6; i++) g += `<line x1="${(W * i) / 6}" x2="${(W * i) / 6}" y1="0" y2="${H}" stroke="var(--line)" stroke-dasharray="2 8"/><line y1="${(H * i) / 6}" y2="${(H * i) / 6}" x1="0" x2="${W}" stroke="var(--line)" stroke-dasharray="2 8"/>`;
    const dots = pts.map((p, i) => {
      const r = 6 + Math.sqrt(Math.max(0, p.net) / max) * 20;
      const lbl = `${p.brand ? p.brand + ' · ' : ''}${p.name} · ${fmt(p.net)}`;
      return `<g class="bn" data-i="${i}" tabindex="0" role="button" aria-label="${esc(lbl)}"><circle class="pulse" cx="${X(p.lng)}" cy="${Y(p.lat)}" r="${r}" fill="${p.color}" style="animation-delay:${i * 230}ms"/><circle class="node" cx="${X(p.lng)}" cy="${Y(p.lat)}" r="${r}" fill="${p.color}" fill-opacity=".55" stroke="${p.color}" stroke-width="2"/></g>`;
    }).join('');
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Branch map">${g}${dots}</svg><div class="tip"></div>`;
    const tip = el.querySelector('.tip');
    el.querySelectorAll('.bn').forEach((n) => {
      const p = pts[n.dataset.i];
      const show = () => {
        tip.innerHTML = `<b>${esc(p.brand ?? '')}</b><div><span>${esc(p.name)}</span><span class="num">${esc(fmt(p.net))}</span></div>`;
        tip.style.left = `${Math.max(4, Math.min(W - 190, X(p.lng) + 18))}px`;
        tip.style.top = `${Math.max(4, Y(p.lat) - 24)}px`;
        tip.classList.add('on');
      };
      n.addEventListener('pointerenter', show);
      n.addEventListener('focus', show);
      n.addEventListener('pointerleave', () => tip.classList.remove('on'));
      n.addEventListener('blur', () => tip.classList.remove('on'));
      n.addEventListener('click', () => p.onClick?.());
      n.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), p.onClick?.()));
      n.style.cursor = 'pointer';
    });
  };
  render();
  let w = el.clientWidth;
  const ro = new ResizeObserver(() => {
    if (Math.abs(el.clientWidth - w) > 8) { w = el.clientWidth; render(); }
  });
  ro.observe(el);
  return () => ro.disconnect();
}

/** Health ring markup (0-100). */
export function ring(score, size = 46) {
  const R = 18, C = 2 * Math.PI * R;
  const col = score >= 75 ? '#34d399' : score >= 55 ? '#fbbf24' : '#fb7185';
  return `<div class="ring" style="width:${size}px;height:${size}px" title="Health ${score}/100"><svg viewBox="0 0 46 46"><circle cx="23" cy="23" r="${R}" fill="none" stroke="var(--line)" stroke-width="4"/><circle cx="23" cy="23" r="${R}" fill="none" stroke="${col}" stroke-width="4" stroke-linecap="round" stroke-dasharray="${(score / 100) * C} ${C}"><animate attributeName="stroke-dasharray" from="0 ${C}" to="${(score / 100) * C} ${C}" dur="1.1s" fill="freeze"/></circle></svg><b>${score}</b></div>`;
}
