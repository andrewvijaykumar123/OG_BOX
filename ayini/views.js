import { api, can } from './api.js';
import { lineChart, spark, donut, heatmap, radar, bubbleMap, ring, PALETTE } from './charts.js';
import { html, raw, str, mount, esc, $, $$, inr, inrFull, num, pct, delta, dateLabel, initials, colorOf, CHANNEL, METHOD, wireFx, toast, modal, confirmDialog, seg } from './ui.js';

const rise = (i) => raw(`style="--i:${i}"`);
const sevIcon = { critical: '⚠', warning: '!', info: '↗' };
const chipFor = (s) => (s === 'active' ? 'ok' : ['suspended', 'erased'].includes(s) ? 'bad' : ['past_due', 'restricted'].includes(s) ? 'warn' : s === 'trial' ? 'info' : '');
const q = (days) => {
  const c = sessionStorage.getItem('ayini.customRange');
  if (c) {
    const [from, to] = c.split(':');
    if (from && to) return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  }
  return `days=${days}`;
};
const bars = (items, valueOf, labelOf, subOf) =>
  items
    .map((t, i) => `<div style="margin-bottom:12px"><div style="display:flex;justify-content:space-between;font-size:13px"><span>${esc(labelOf(t))}</span><b class="num">${subOf(t)}</b></div><div class="bar"><i style="width:${(valueOf(t) / (valueOf(items[0]) || 1)) * 100}%;animation-delay:${i * 60}ms;background:${PALETTE[i % PALETTE.length]}"></i></div></div>`)
    .join('');
const dishRow = (t) => `${inr(t.gross)} <span class="mute">· ${num(t.qty)} sold</span>`;

/* ---------- shared blocks ---------- */
function kpi({ label, value, fmt = 'num', d, series, color = '#7c5cff', hero = false, sub }, i = 0) {
  return html`<div class="card kpi hover rise ${hero ? 'hero' : ''}" ${rise(i)}>
    <div class="l">${label}</div>
    <div class="v num" data-count="${value ?? 0}" data-fmt="${fmt}">0</div>
    <div class="l">${d === undefined ? '' : delta(d)} <span>${sub ?? 'vs previous period'}</span></div>
    <div class="spark">${series ? raw(spark(series, color)) : ''}</div>
  </div>`;
}

function trendCard(root, d, h = 300) {
  const labels = [...d.series.map((s) => s.d), ...d.forecast.map((f) => f.d)];
  const n = d.series.length;
  if (!n) return () => {};
  const pad = (arr) => [...arr, ...d.forecast.map(() => null)];
  const last = d.series.at(-1).net;
  return lineChart($('[data-trend]', root), {
    labels,
    height: h,
    fmt: inrFull,
    axisFmt: inr,
    xFmt: dateLabel,
    series: [
      { name: 'Previous period', color: '#8d96b8', dash: true, values: pad(d.prevSeries.map((s) => s.net)) },
      { name: 'Net sales', color: '#7c5cff', area: true, values: pad(d.series.map((s) => s.net)) },
      { name: 'Forecast', color: '#22d3ee', dash: true, values: [...Array(n - 1).fill(null), last, ...d.forecast.map((f) => f.net)], lo: [last, ...d.forecast.map((f) => f.lo)], hi: [last, ...d.forecast.map((f) => f.hi)] },
    ],
  });
}
const trendShell = (title = 'Sales trend') => html`<div class="card rise" ${rise(6)}>
  <h3>${title}<span class="sp"></span><span class="legend"><span><i style="background:#7c5cff"></i>Net sales</span><span><i style="background:#8d96b8"></i>Previous</span><span><i style="background:#22d3ee"></i>14-day outlook</span></span></h3>
  <div data-trend></div></div>`;

function branchTable(rows, { link, showBrand = true, limit } = {}) {
  const sorted = [...rows];
  const max = Math.max(1, ...sorted.map((r) => r.net));
  const body = (list) =>
    list
      .map(
        (b) => `<tr class="link" role="link" tabindex="0" data-go="${esc(link(b))}"><td><span class="nm">${esc(b.name)}</span><span class="sub">${esc(showBrand ? `${b.brand ?? ''} · ${b.city}` : b.city)}</span></td>
      <td class="num">${inrFull(b.net)}<div class="bar"><i style="width:${(b.net / max) * 100}%"></i></div></td><td class="num">${num(b.orders)}</td><td class="num">${inr(b.aov)}</td>
      <td>${str(delta(b.growthBps))}</td><td class="num">${pct(b.prepOnTimeBps, 0)}</td><td class="num">${pct(b.repeatBps, 0)}</td><td>${ring(b.health.score, 38)}</td></tr>`,
      )
      .join('');
  const cols = { net: 'Net sales', orders: 'Orders', aov: 'Avg bill', growthBps: 'Growth', prepOnTimeBps: 'On time', repeatBps: 'Repeat', health: 'Health' };
  return {
    html: html`<div class="scroll" tabindex="0" role="region" aria-label="Data table"><table class="tbl"><thead><tr><th class="l">Branch</th>${raw(Object.entries(cols).map(([k, l]) => `<th data-s="${k}" tabindex="0" role="button" aria-sort="none">${l}</th>`).join(''))}</tr></thead><tbody>${raw(body(limit ? sorted.slice(0, limit) : sorted))}</tbody></table></div>`,
    wire(el) {
      let dir = 1;
      let lastCol = null;
      const sortBy = (th) => {
        const k = th.dataset.s;
        const val = (r) => (k === 'health' ? r.health.score : r[k] ?? -1);
        dir = lastCol === k ? -dir : 1;
        lastCol = k;
        $$('th[data-s]', el).forEach((h) => h.setAttribute('aria-sort', h === th ? (dir > 0 ? 'descending' : 'ascending') : 'none'));
        sorted.sort((a, b) => dir * (val(b) - val(a)));
        $('tbody', el).innerHTML = body(limit ? sorted.slice(0, limit) : sorted);
      };
      $$('th[data-s]', el).forEach((th) => {
        th.addEventListener('click', () => sortBy(th));
        th.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), sortBy(th)));
      });
      el.addEventListener('click', (e) => {
        const tr = e.target.closest('tr[data-go]');
        if (tr) location.hash = tr.dataset.go;
      });
      el.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const tr = e.target.closest('tr[data-go]');
        if (tr) { e.preventDefault(); location.hash = tr.dataset.go; }
      });
    },
  };
}

function mixCards(root, d) {
  const ch = Object.entries(d.channel).sort((a, b) => b[1].net - a[1].net);
  donut($('[data-channel]', root), {
    items: ch.map(([k, v], i) => ({ label: CHANNEL[k] ?? k, value: v.net, color: PALETTE[i % PALETTE.length] })),
    center: { value: num(ch.reduce((a, c) => a + c[1].orders, 0)), label: 'orders' },
    fmt: (v, t) => `${Math.round((v / t) * 100)}%`,
  });
  const pm = Object.entries(d.method).sort((a, b) => b[1] - a[1]);
  const sum = pm.reduce((a, b) => a + b[1], 0) || 1;
  $('[data-method]', root).innerHTML = pm
    .map(([k, v], i) => `<div style="margin-bottom:14px"><div style="display:flex;justify-content:space-between;font-size:13px"><span>${esc(METHOD[k] ?? k)}</span><b class="num">${inr(v)} <span class="mute">· ${Math.round((v / sum) * 100)}%</span></b></div><div class="bar"><i style="width:${(v / sum) * 100}%;background:${PALETTE[i % PALETTE.length]};animation-delay:${i * 80}ms"></i></div></div>`)
    .join('');
  heatmap($('[data-heat]', root), d.heat);
}

const mixShell = () => html`<div class="grid g-3" style="margin-top:16px">
  <div class="card rise" ${rise(1)}><h3>Channel mix</h3><div data-channel></div></div>
  <div class="card rise" ${rise(2)}><h3>Payment mix</h3><div data-method></div></div>
  <div class="card rise" ${rise(3)}><h3>Busiest hours <span class="sp"></span><span class="mute" style="text-transform:none;letter-spacing:0">orders</span></h3><div data-heat></div></div></div>`;

const alertRows = (list, ack) =>
  list
    .map(
      (a) => `<div class="alert ${a.severity}"><span class="ic">${sevIcon[a.severity]}</span><p>${esc(a.message)}<br><small>${esc(a.brand ?? '')}${a.branch ? ` · ${esc(a.branch)}` : ''} · ${dateLabel(a.day)}</small></p>${ack ? `<button class="btn" data-ack="${esc(a.id)}">Acknowledge</button>` : ''}</div>`,
    )
    .join('') || '<p class="mute">All clear. No open alerts.</p>';

function brandCard(b, i, max) {
  return html`<a href="#/brands/${b.id}" class="card brand-card hover rise" ${rise(i)}>
    <div class="hd"><span class="avatar" style="background:${colorOf(b.id)}">${initials(b.name)}</span><div style="min-width:0;flex:1"><b style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${b.name}</b>
      <span class="chip ${chipFor(b.status)}">${b.status}</span> <span class="chip">${b.plan}</span></div>${raw(ring(b.health.score))}</div>
    <div style="height:46px">${raw(spark(b.spark, colorOf(b.id), { h: 46 }))}</div>
    <div class="row"><span>Net sales</span><b>${inr(b.net)} ${delta(b.growthBps)}</b></div>
    <div class="row"><span>Orders · Avg bill</span><b>${num(b.orders)} · ${inr(b.aov)}</b></div>
    <div class="row"><span>Branches</span><b>${b.outlets}</b></div>
    <div class="bar"><i style="width:${(b.net / max) * 100}%;background:${colorOf(b.id)}"></i></div></a>`;
}

const skeleton = () => mount(document.createElement('div'), html``);

/* ---------- views ---------- */
export const views = {};

views.overview = async ({ root, days, setTitle, onClean }) => {
  setTitle('Portfolio overview', 'Every brand and branch, one view');
  mount(root, html`<div class="grid g-kpi">${raw(Array(6).fill('<div class="skel" style="height:130px"></div>').join(''))}</div><div class="skel" style="height:340px;margin-top:16px"></div>`);
  const [d, al] = await Promise.all([api(`/overview?${q(days)}`), api('/alerts')]);
  const k = d.kpis;
  const s = d.series;
  const maxBrand = Math.max(1, ...d.brands.map((b) => b.net));
  mount(root, html`<div class="view">
    <div class="grid g-kpi">
      ${kpi({ label: 'Net sales', value: k.net, fmt: 'inr', d: d.deltas.net, series: s.map((x) => x.net), hero: true }, 0)}
      ${kpi({ label: 'Orders', value: k.orders, d: d.deltas.orders, series: s.map((x) => x.orders), color: '#22d3ee' }, 1)}
      ${kpi({ label: 'Average bill', value: k.aov, fmt: 'inr', d: d.deltas.aov, color: '#ffb454', series: s.map((x) => (x.orders ? x.takings / x.orders : 0)) }, 2)}
      ${kpi({ label: 'Repeat customers', value: k.repeatBps, fmt: 'pct', sub: `${d.deltas.repeat >= 0 ? '+' : ''}${(d.deltas.repeat / 100).toFixed(1)} pts vs previous`, color: '#f472b6' }, 3)}
      ${kpi({ label: 'Kitchen on time', value: k.prepOnTimeBps ?? 0, fmt: 'pct', sub: k.prepAvgMin ? `avg ${k.prepAvgMin} min prep` : 'orders ready within 15 min', color: '#34d399' }, 4)}
      ${kpi({ label: 'Platform MRR', value: d.platform.mrrMinor, fmt: 'inr', sub: `${d.platform.activeBrands} active brands · ${d.platform.branches} branches` }, 5)}
    </div>
    <div class="grid g-main" style="margin-top:16px">${trendShell()}
      <div class="card narr rise" ${rise(7)}><h3>Ayini insights <span class="sp"></span><span class="chip info">auto-generated</span></h3>${raw(d.narrative.map((t) => `<p>${esc(t)}</p>`).join(''))}</div></div>
    <h2 style="margin:28px 0 12px;font-size:16px">Brands</h2>
    <div class="grid g-3">${d.brands.map((b, i) => brandCard(b, i, maxBrand))}</div>
    <div class="grid g-main" style="margin-top:16px">
      <div class="card rise" ${rise(2)}><h3>Branch leaderboard <span class="sp"></span><a href="#/brands" class="chip info">All brands →</a></h3><div data-lb></div></div>
      <div class="card rise" ${rise(3)}><h3>Branch map <span class="sp"></span><span class="mute" style="text-transform:none;letter-spacing:0">size = sales</span></h3><div class="mapbox" data-map></div></div></div>
    ${mixShell()}
    <div class="card rise" style="margin-top:16px"><h3>Open alerts <span class="sp"></span><a href="#/alerts" class="chip warn">${al.alerts.length} open</a></h3>${raw(alertRows(al.alerts.slice(0, 5)))}</div></div>`);
  onClean?.(trendCard(root, d));
  const tb = branchTable(d.branches, { link: (b) => `/brands/${b.tenantId}/${b.id}`, limit: 10 });
  mount($('[data-lb]', root), tb.html);
  tb.wire($('[data-lb]', root));
  onClean?.(bubbleMap($('[data-map]', root), d.branches.map((b) => ({ ...b, color: colorOf(b.tenantId), onClick: () => (location.hash = `/brands/${b.tenantId}/${b.id}`) })), { fmt: inr }));
  mixCards(root, d);
  wireFx(root);
};

views.brands = async ({ root, days, setTitle, mfa, rerender }) => {
  setTitle('Brands', 'One tenant per restaurant brand');
  const d = await api(`/overview?${q(days)}`);
  const max = Math.max(1, ...d.brands.map((b) => b.net));
  mount(root, html`<div class="view"><div style="display:flex;gap:10px;margin-bottom:16px;flex-wrap:wrap">${can('onboard') ? raw('<button class="btn pri" data-new>＋ Onboard a brand</button>') : ''}<a class="btn" href="#/compare?ids=${d.brands.slice(0, 3).map((b) => b.id).join(',')}">Compare brands</a></div>
    <div class="grid g-3">${d.brands.map((b, i) => brandCard(b, i, max))}</div></div>`);
  $('[data-new]', root)?.addEventListener('click', () => onboard(mfa, rerender));
  wireFx(root);
};

views.brand = async ({ root, days, params, setTitle, mfa, rerender, onClean }) => {
  const [id] = params;
  setTitle('Brand', '');
  mount(root, html`<div class="skel" style="height:420px"></div>`);
  const d = await api(`/brands/${encodeURIComponent(id)}?${q(days)}`);
  const b = d.brand, k = d.kpis;
  setTitle(b.name, `${b.region ?? 'Brand'} · ${d.branches.length} branches`, [['Brands', '#/brands']]);
    mount(root, html`<div class="view">
    <div class="card rise" style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin-bottom:16px"><span class="avatar" style="background:${colorOf(b.id)};width:56px;height:56px;font-size:21px">${initials(b.name)}</span>
      <div style="flex:1;min-width:200px"><b style="font-size:19px">${b.name}</b><div style="margin-top:4px"><span class="chip ${chipFor(b.status)}"><span class="dot"></span>${b.status}</span> <span class="chip">${b.plan} plan</span></div>
      <div class="mute" style="font-size:12px;margin-top:6px">${b.ownerEmail ?? ''}</div></div>
      ${raw(ring(d.health.score, 64))}
      <div style="display:flex;gap:8px;flex-wrap:wrap">${can('plan') ? raw('<button class="btn" data-plan>Change plan</button>') : ''}${can('rebuild') ? raw('<button class="btn" data-rebuild>Rebuild rollups</button>') : ''}<a class="btn pri" href="#/brands/${id}/control">Control centre</a></div></div>
    <div class="grid g-kpi">
      ${kpi({ label: 'Net sales', value: k.net, fmt: 'inr', d: d.deltas.net, series: d.series.map((x) => x.net), hero: true }, 0)}
      ${kpi({ label: 'Orders', value: k.orders, d: d.deltas.orders, series: d.series.map((x) => x.orders), color: '#22d3ee' }, 1)}
      ${kpi({ label: 'Average bill', value: k.aov, fmt: 'inr', d: d.deltas.aov, color: '#ffb454' }, 2)}
      ${kpi({ label: 'Repeat customers', value: k.repeatBps, fmt: 'pct', sub: 'of identified customers', color: '#f472b6' }, 3)}
      ${kpi({ label: 'Discount rate', value: k.discountBps, fmt: 'pct', sub: `refunds ${pct(k.refundBps)} · cancels ${pct(k.cancelBps)}`, color: '#fb7185' }, 4)}</div>
    <div style="margin-top:16px">${trendShell()}</div>
    <div class="card rise" style="margin-top:16px"><h3>Branches</h3><div data-lb></div></div>
    <div class="grid g-2" style="margin-top:16px"><div class="card rise"><h3>Top dishes</h3>${raw(bars(d.topItems, (t) => t.gross, (t) => t.name, dishRow))}</div>
      <div class="card rise"><h3>Open alerts</h3>${raw(alertRows(d.alerts.map((a) => ({ ...a, brand: b.name }))))}</div></div>
    ${mixShell()}</div>`);
  onClean?.(trendCard(root, d));
  const tb = branchTable(d.branches.map((x) => ({ ...x, brand: b.name })), { link: (x) => `/brands/${id}/${x.id}`, showBrand: false });
  mount($('[data-lb]', root), tb.html);
  tb.wire($('[data-lb]', root));
  mixCards(root, d);
  wireFx(root);
  $('[data-plan]', root)?.addEventListener('click', async () => {
    try {
      const me = await api('/me');
      const m = modal(html`<h2>Change plan</h2><p class="mute">${b.name} is on ${b.plan}.</p><div class="grid" style="margin-top:14px">${raw(Object.entries(me.plans).map(([key, p]) => `<button class="btn ${key === b.plan ? 'pri' : ''}" data-p="${key}" style="justify-content:space-between"><b>${esc(p.name)}</b><span>${p.outlets} branches · ${num(p.ordersPerMonth)} orders/mo · ${inrFull(p.priceMinor)}</span></button>`).join(''))}</div>`);
      $$('[data-p]', m.el).forEach((btn) => (btn.onclick = async () => {
        m.close();
        const c = await confirmDialog({ title: 'Confirm plan change', body: `Switch ${b.name} to ${btn.dataset.p}.`, mfa });
        if (!c) return;
        try { const r = await api(`/brands/${encodeURIComponent(id)}/plan`, { method: 'POST', body: { plan: btn.dataset.p, confirm: c } }); toast(r.pending ? 'Sent for approval by a second owner' : 'Plan updated', 'ok'); rerender(); } catch (e) { toast(e.message, 'bad'); }
      }));
    } catch (e) { toast(e.message, 'bad'); }
  });
  $('[data-rebuild]', root)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try { const r = await api(`/brands/${encodeURIComponent(id)}/rebuild`, { method: 'POST', body: { from: d.range.from, to: d.range.to } }); toast(`Rebuilt ${r.days} branch-days`, 'ok'); rerender(); } catch (err) { btn.disabled = false; toast(err.message, 'bad'); }
  });
};

views.branch = async ({ root, days, params, setTitle, onClean }) => {
  const [id, oid] = params;
  mount(root, html`<div class="skel" style="height:420px"></div>`);
  const d = await api(`/brands/${encodeURIComponent(id)}/branches/${encodeURIComponent(oid)}?${q(days)}`);
  const b = d.branch, p = b.health.parts;
  setTitle(b.name, `${d.brand.name} · ${b.city || 'Main'}`, [['Brands', '#/brands'], [d.brand.name, `#/brands/${id}`]]);
  const vs = (bps, label) => html`<span class="chip ${bps >= 0 ? 'ok' : 'bad'}">${label} ${bps >= 0 ? '+' : ''}${(bps / 100).toFixed(1)}%</span>`;
  mount(root, html`<div class="view">
    <div class="card rise" style="display:flex;gap:18px;align-items:center;flex-wrap:wrap;margin-bottom:16px">${raw(ring(b.health.score, 64))}
      <div style="flex:1;min-width:220px"><b style="font-size:18px">Rank ${d.rank.position} of ${d.rank.of} in ${d.brand.name}</b><div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">${vs(d.vsBrand.netBps ?? 0, 'sales vs brand avg')} ${vs(d.vsBrand.aovBps ?? 0, 'avg bill')} <span class="chip ${d.vsBrand.repeatBps == null ? '' : d.vsBrand.repeatBps >= 0 ? 'ok' : 'bad'}">repeat ${d.vsBrand.repeatBps == null ? '—' : `${d.vsBrand.repeatBps >= 0 ? '+' : ''}${(d.vsBrand.repeatBps / 100).toFixed(1)} pts`}</span></div></div></div>
    <div class="grid g-kpi">
      ${kpi({ label: 'Net sales', value: b.net, fmt: 'inr', d: b.growthBps, series: d.series.map((x) => x.net), hero: true }, 0)}
      ${kpi({ label: 'Orders', value: b.orders, d: d.prev.orders ? Math.round(((b.orders - d.prev.orders) * 10000) / d.prev.orders) : null, series: d.series.map((x) => x.orders), color: '#22d3ee' }, 1)}
      ${kpi({ label: 'Average bill', value: b.aov, fmt: 'inr', color: '#ffb454', sub: 'per order' }, 2)}
      ${kpi({ label: 'Kitchen on time', value: b.prepOnTimeBps ?? 0, fmt: 'pct', sub: b.prepAvgMin ? `avg ${b.prepAvgMin} min prep` : '', color: '#34d399' }, 3)}
      ${kpi({ label: 'Refund rate', value: b.refundBps, fmt: 'pct', sub: `cancels ${pct(b.cancelBps)} · discounts ${pct(b.discountBps)}`, color: '#fb7185' }, 4)}</div>
    <div class="grid g-main" style="margin-top:16px">${trendShell()}<div class="card rise"><h3>Health breakdown</h3><div data-radar></div><p class="mute" style="font-size:12px;text-align:center;margin-top:6px">Growth ${p.growth}/35 · Speed ${p.speed}/25 · Leakage ${p.leakage}/20 · Loyalty ${p.loyalty}/20</p></div></div>
    <div class="card rise" style="margin-top:16px"><h3>Top dishes at this branch</h3>${raw(bars(d.topItems, (t) => t.gross, (t) => t.name, dishRow))}</div>
    ${mixShell()}</div>`);
  onClean?.(trendCard(root, d));
  radar($('[data-radar]', root), [{ label: 'Growth', value: p.growth / 35 }, { label: 'Speed', value: p.speed / 25 }, { label: 'Leakage', value: p.leakage / 20 }, { label: 'Loyalty', value: p.loyalty / 20 }], colorOf(id));
  mixCards(root, d);
  wireFx(root);
};

views.compare = async ({ root, days, query, setTitle, onClean }) => {
  setTitle('Compare brands', 'Side by side performance');
  const list = (await api('/brands')).brands;
  if (list.length < 2) {
    mount(root, html`<div class="view"><div class="card"><h3>Compare brands</h3><p class="mute" style="margin-top:8px">Add at least two brands to compare their performance side by side.</p><a class="btn pri" href="#/brands" style="margin-top:14px">Go to brands</a></div></div>`);
    return;
  }
  let ids = (query.get('ids') ?? list.slice(0, 3).map((b) => b.id).join(',')).split(',').filter(Boolean);
  let stopChart = null;
  let cmpSeq = 0;
  onClean?.(() => { cmpSeq++; stopChart?.(); });
  const paint = async () => {
    const mySeq = ++cmpSeq;
    if (ids.length < 2) {
      stopChart?.();
      stopChart = null;
      $('[data-cmp]', root).innerHTML = '<div class="card"><p class="mute">Select at least 2 brands above to compare.</p></div>';
      return;
    }
    try {
      const r = await api(`/compare?ids=${encodeURIComponent(ids.join(','))}&${q(days)}`);
      if (mySeq !== cmpSeq) return;
      if (!r.brands?.length || !r.brands[0]?.series?.length) {
        $('[data-cmp]', root).innerHTML = '<div class="card"><p class="mute">No comparison data for the selected brands in this range.</p></div>';
        return;
      }
      const rows = [['Net sales', 'net', inr, true], ['Orders', 'orders', num, true], ['Average bill', 'aov', inr, true], ['Growth', 'growthBps', pct, true], ['Repeat customers', 'repeatBps', pct, true], ['Kitchen on time', 'prepOnTimeBps', pct, true], ['Refund rate', 'refundBps', pct, false], ['Discount rate', 'discountBps', pct, false], ['Health', 'health', (v) => v, true]];
      const val = (b, key) => (key === 'health' ? b.health.score : b[key] ?? 0);
      const cell = (b, [, key, f, hi]) => {
        const all = r.brands.map((x) => val(x, key));
        const win = val(b, key) === (hi ? Math.max(...all) : Math.min(...all));
        return `<td class="num ${win ? 'up' : ''}" ${win ? 'style="font-weight:700"' : ''}>${f(val(b, key))}</td>`;
      };
      $('[data-cmp]', root).innerHTML = `<div class="card rise"><h3>Net sales per day</h3><div data-cc></div></div>
        <div class="card rise" style="margin-top:16px"><div class="scroll" tabindex="0" role="region" aria-label="Data table"><table class="tbl"><thead><tr><th class="l">Metric</th>${r.brands.map((b) => `<th>${esc(b.name)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr><td>${row[0]}</td>${r.brands.map((b) => cell(b, row)).join('')}</tr>`).join('')}</tbody></table></div></div>`;
      const labels = r.brands[0].series.map((_, i) => new Date(Date.parse(`${r.range.from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));
      stopChart?.();
      stopChart = lineChart($('[data-cc]', root), { labels, height: 320, fmt: inrFull, axisFmt: inr, xFmt: dateLabel, series: r.brands.map((b, i) => ({ name: b.name, color: PALETTE[i % PALETTE.length], values: b.series, area: i === 0 })) });
    } catch (err) {
      toast(err.message, 'bad');
    }
  };
  mount(root, html`<div class="view"><div class="card" style="margin-bottom:16px"><h3>Choose 2-6 brands</h3><div style="display:flex;gap:8px;flex-wrap:wrap" data-pick>${raw(list.map((b) => `<button class="btn ${ids.includes(b.id) ? 'pri' : ''}" data-id="${esc(b.id)}">${esc(b.name)}</button>`).join(''))}</div></div><div data-cmp></div></div>`);
  $('[data-pick]', root).onclick = (e) => {
    const b = e.target.closest('[data-id]');
    if (!b) return;
    ids = ids.includes(b.dataset.id) ? ids.filter((x) => x !== b.dataset.id) : [...ids, b.dataset.id].slice(-6);
    $$('[data-id]', root).forEach((x) => x.classList.toggle('pri', ids.includes(x.dataset.id)));
    if (ids.length >= 2) history.replaceState(null, '', `#/compare?ids=${ids.join(',')}`);
    paint();
  };
  await paint();
};

views.alerts = async ({ root, setTitle, rerender, refreshAlertBadge }) => {
  setTitle('Alerts', 'Anomalies found in daily branch performance');
  let sev = 'all';
  const allowAck = can('alerts');
  const data = (await api('/alerts', { fresh: true })).alerts;
  const paint = () => {
    const allChip = $('[data-seg] [data-v="all"]', root);
    if (allChip) allChip.textContent = `All (${data.length})`;
    $('[data-list]', root).innerHTML = alertRows(data.filter((a) => sev === 'all' || a.severity === sev), allowAck);
  };
  mount(root, html`<div class="view"><div style="display:flex;gap:12px;margin-bottom:16px;flex-wrap:wrap"><div data-seg></div>${allowAck ? raw('<button class="btn" data-scan>Scan now</button>') : ''}</div><div class="card"><div data-list></div></div></div>`);
  seg($('[data-seg]', root), [['all', `All (${data.length})`], ['critical', 'Critical'], ['warning', 'Warning'], ['info', 'Info']], sev, (v) => { sev = v; paint(); });
  paint();
  root.onclick = async (e) => {
    const ack = e.target.closest('[data-ack]');
    if (!ack || ack.disabled) return;
    ack.disabled = true;
    try {
      await api(`/alerts/${encodeURIComponent(ack.dataset.ack)}/ack`, { method: 'POST', body: {} });
      const idx = data.findIndex((a) => a.id === ack.dataset.ack);
      if (idx >= 0) data.splice(idx, 1);
      paint();
      refreshAlertBadge?.();
      toast('Acknowledged', 'ok');
    } catch (err) {
      ack.disabled = false;
      toast(err.message, 'bad');
    }
  };
  const scanBtn = $('[data-scan]', root);
  if (scanBtn) {
    scanBtn.onclick = async () => {
      scanBtn.disabled = true;
      try {
        const r = await api('/alerts/scan', { method: 'POST', body: { days: 7 } });
        toast(`${r.created} new alert${r.created === 1 ? '' : 's'}`, 'ok');
        refreshAlertBadge?.();
        rerender();
      } catch (err) {
        scanBtn.disabled = false;
        toast(err.message, 'bad');
      }
    };
  }
};

views.usage = async ({ root, setTitle }) => {
  setTitle('Plans & usage', 'Subscriptions, limits and consumption');
  const d = await api('/usage');
  const total = d.tenants.reduce((a, t) => ({ mrr: a.mrr + t.mrrMinor, orders: a.orders + t.orders, api: a.api + t.apiCalls }), { mrr: 0, orders: 0, api: 0 });
  const hot = d.tenants.filter((t) => t.orderUsageBps > 8000).length;
  mount(root, html`<div class="view"><div class="grid g-kpi">
    ${kpi({ label: 'Monthly recurring revenue', value: total.mrr, fmt: 'inr', sub: d.month, hero: true }, 0)}
    ${kpi({ label: 'Orders this month', value: total.orders, sub: 'across all brands' }, 1)}
    ${kpi({ label: 'API calls', value: total.api, sub: 'metered, approximate' }, 2)}
    ${kpi({ label: 'Near plan limit', value: hot, sub: 'brands above 80% of orders' }, 3)}</div>
    <div class="card rise" style="margin-top:16px"><h3>Usage by brand · ${d.month}</h3><div class="scroll" tabindex="0" role="region" aria-label="Data table"><table class="tbl"><thead><tr><th class="l">Brand</th><th>Plan</th><th>Branches</th><th>Orders vs limit</th><th>API calls</th><th>MRR</th></tr></thead><tbody>${raw(d.tenants.map((t) => `<tr class="link" role="link" tabindex="0" data-go="/brands/${esc(encodeURIComponent(t.id))}"><td><span class="nm">${esc(t.name)}</span><span class="chip ${chipFor(t.status)}">${esc(t.status)}</span></td><td class="num">${esc(t.plan)}</td><td class="num">${t.outlets}/${t.outletLimit}</td><td><div class="num" style="font-size:12px">${num(t.orders)} / ${num(t.orderLimit)}</div><div class="bar"><i style="width:${Math.min(100, t.orderUsageBps / 100)}%;${t.orderUsageBps > 8000 ? 'background:#fb7185' : ''}"></i></div></td><td class="num">${num(t.apiCalls)}</td><td class="num">${inrFull(t.mrrMinor)}</td></tr>`).join(''))}</tbody></table></div></div>
    <div class="grid g-3" style="margin-top:16px">${raw(Object.values(d.plans).map((p, i) => `<div class="card hover rise" style="--i:${i}"><h3>${esc(p.name)}</h3><div class="num" style="font-size:28px;font-weight:600">${inrFull(p.priceMinor)}<span class="mute" style="font-size:13px"> /mo</span></div><p class="mute" style="margin-top:8px">Up to ${p.outlets} branches<br>${num(p.ordersPerMonth)} orders per month</p></div>`).join(''))}</div></div>`);
  root.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-go]'); if (tr) location.hash = tr.dataset.go; });
  root.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { const tr = e.target.closest('tr[data-go]'); if (tr) { e.preventDefault(); location.hash = tr.dataset.go; } } });
  wireFx(root);
};

views.audit = async ({ root, setTitle }) => {
  setTitle('Audit log', 'Hash-chained record of every console action');
  const first = await api('/audit', { fresh: true });
  let entries = first.entries;
  const paint = () => {
    $('[data-list]', root).innerHTML = entries.length
      ? entries.map((e) => `<div class="alert info"><span class="ic">${e.action.startsWith('login.f') || e.action.includes('locked') ? '⚠' : '•'}</span><p><b>${esc(e.action)}</b> ${e.target ? `on <code>${esc(e.target)}</code>` : ''}<br><small>${esc(e.actor)} · ${new Date(e.ts).toLocaleString('en-IN')}${e.ip ? ` · ${esc(e.ip)}` : ''}${Object.keys(e.detail).length ? ` · ${esc(JSON.stringify(e.detail))}` : ''}</small></p></div>`).join('')
      : '<p class="mute">No audit entries yet.</p>';
  };
  mount(root, html`<div class="view"><div class="card" style="margin-bottom:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><span class="chip ${first.brokenAt ? 'bad' : 'ok'}"><span class="dot"></span>${first.brokenAt ? `Chain broken at #${first.brokenAt}` : 'Chain verified'}</span><span class="mute">Each entry's checksum covers the one before it; the table cannot be edited or deleted.</span></div><div class="card"><div data-list></div>${raw(entries.length >= 100 ? '<button class="btn" data-more style="margin-top:12px">Load older</button>' : '')}</div></div>`);
  paint();
  const moreBtn = $('[data-more]', root);
  if (moreBtn) moreBtn.onclick = async () => {
    moreBtn.disabled = true;
    try {
      const r = await api(`/audit?before=${entries.at(-1)?.seq ?? 0}`);
      entries = entries.concat(r.entries);
      paint();
      if (!r.entries.length) moreBtn.remove();
      else moreBtn.disabled = false;
    } catch (err) {
      moreBtn.disabled = false;
      toast(err.message, 'bad');
    }
  };
};

views.settings = async ({ root, setTitle, openThemePicker, triggerInstall, hasInstall, signOut }) => {
  setTitle('Settings', 'Appearance, app & session');
  const me = await api('/me');
  mount(root, html`<div class="view grid g-2"><div class="card"><h3>Appearance</h3><p class="mute" style="margin-bottom:12px">Choose a console theme. Changes apply immediately.</p><button class="btn pri" data-theme-pick>Choose theme</button><p class="mute" style="margin-top:12px">Animations respect your system's reduced-motion setting.</p></div>
    <div class="card"><h3>Session</h3><p>Signed in as <b>${me.actor}</b></p><p class="mute">Two-step verification: ${me.mfa ? 'on' : 'off'}. Idle sessions end after 30 minutes; every session ends after 8 hours.</p><div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px"><button class="btn bad" data-out>Sign out</button>${hasInstall?.() ? raw('<button class="btn" data-install-app>Install Ayini app</button>') : ''}</div></div>
    <div class="card"><h3>Keyboard</h3><p><kbd>⌘</kbd> / <kbd>Ctrl</kbd> + <kbd>K</kbd> command palette<br><br><kbd>g</kbd> then <kbd>o</kbd> overview · <kbd>b</kbd> brands · <kbd>a</kbd> alerts · <kbd>c</kbd> compare · <kbd>u</kbd> usage</p></div></div>`);
  $('[data-theme-pick]', root).onclick = openThemePicker;
  $('[data-install-app]', root)?.addEventListener('click', triggerInstall);
  $('[data-out]', root).onclick = signOut;
};

/* ---------- onboarding wizard ---------- */
export function onboard(mfa, done) {
  const st = { brand: { name: '', plan: 'growth', region: '', ownerName: '', ownerEmail: '' }, branches: [{ name: '', code: '', city: '' }], step: 0 };
  const m = modal(html`<div data-wiz></div>`, { wide: true });
  const body = $('[data-wiz]', m.el);
  const steps = (n) => raw(`<div class="steps">${[0, 1, 2].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</div>`);
  const paint = () => {
    if (st.step === 0)
      mount(body, html`<h2>Onboard a brand</h2><p class="mute">Step 1 of 3 · Brand and owner</p>${steps(0)}<form data-f>
        <div class="field"><label for="ob-name">Brand name</label><input id="ob-name" class="in" name="name" required minlength="2" value="${st.brand.name}"></div>
        <div class="grid g-2"><div class="field"><label for="ob-oname">Owner name</label><input id="ob-oname" class="in" name="ownerName" required value="${st.brand.ownerName}"></div><div class="field"><label for="ob-oemail">Owner email</label><input id="ob-oemail" class="in" name="ownerEmail" type="email" required value="${st.brand.ownerEmail}"></div></div>
        <div class="grid g-2"><div class="field"><label for="ob-reg">Region</label><input id="ob-reg" class="in" name="region" value="${st.brand.region}"></div><div class="field"><label for="ob-plan">Plan</label><select id="ob-plan" class="in" name="plan">${raw(['starter', 'growth', 'enterprise'].map((p) => `<option ${p === st.brand.plan ? 'selected' : ''}>${p}</option>`).join(''))}</select></div></div>
        <div class="acts"><button type="button" class="btn" data-x>Cancel</button><button class="btn pri">Next: branches →</button></div></form>`);
    else if (st.step === 1)
      mount(body, html`<h2>Branches</h2><p class="mute">Step 2 of 3 · Add each location (code is 2-4 capital letters or digits)</p>${steps(1)}<form data-f>
        ${raw(st.branches.map((b, i) => `<div class="onboard-row"><div class="field" style="margin:0"><label for="ob-bn-${i}">Name</label><input id="ob-bn-${i}" class="in" data-k="name" data-i="${i}" aria-label="Branch ${i + 1} name" required value="${esc(b.name)}"></div><div class="field" style="margin:0"><label for="ob-bc-${i}">Code</label><input id="ob-bc-${i}" class="in" data-k="code" data-i="${i}" aria-label="Branch ${i + 1} code" required maxlength="4" pattern="[A-Z0-9]{2,4}" value="${esc(b.code)}"></div><div class="field" style="margin:0"><label for="ob-bct-${i}">City</label><input id="ob-bct-${i}" class="in" data-k="city" data-i="${i}" aria-label="Branch ${i + 1} city" required value="${esc(b.city)}"></div><button type="button" class="btn icon" data-del="${i}" aria-label="Remove branch">✕</button></div>`).join(''))}
        <button type="button" class="btn" data-add>＋ Add branch</button><div class="acts"><button type="button" class="btn" data-back>Back</button><button class="btn pri">Next: review →</button></div></form>`);
    else
      mount(body, html`<h2>Review</h2><p class="mute">Step 3 of 3 · Confirm to create the tenant</p>${steps(2)}<div class="card"><b>${st.brand.name}</b> <span class="chip">${st.brand.plan}</span><p class="mute">${st.brand.ownerName} · ${st.brand.ownerEmail}</p>${raw(st.branches.map((b) => `<div style="display:flex;justify-content:space-between;padding:6px 0;border-top:1px solid var(--line)"><span>${esc(b.name)}</span><span class="mute">${esc(b.code)} · ${esc(b.city)}</span></div>`).join(''))}</div>
        <form data-f><div class="field" style="margin-top:16px"><label for="ob-pw">Confirm with your password</label><input id="ob-pw" class="in" type="password" name="pw" required autocomplete="current-password"></div>${mfa ? raw('<div class="field"><label for="ob-code">Authenticator code</label><input id="ob-code" class="in num" name="code" inputmode="numeric" maxlength="6"></div>') : ''}<p class="err" data-err></p>
        <div class="acts"><button type="button" class="btn" data-back>Back</button><button class="btn pri">Create brand</button></div></form>`);
    wire();
  };
  const wire = () => {
    const f = $('[data-f]', body);
    $('[data-x]', body)?.addEventListener('click', m.close);
    $('[data-back]', body)?.addEventListener('click', () => { st.step--; paint(); });
    $$('[data-k]', body).forEach((i) => i.addEventListener('input', () => {
      if (i.dataset.k === 'code') i.value = i.value.toUpperCase();
      st.branches[i.dataset.i][i.dataset.k] = i.value;
    }));
    $$('[data-del]', body).forEach((b) => (b.onclick = () => { if (st.branches.length > 1) { st.branches.splice(Number(b.dataset.del), 1); paint(); } }));
    $('[data-add]', body)?.addEventListener('click', () => { st.branches.push({ name: '', code: '', city: '' }); paint(); });
    f.onsubmit = async (e) => {
      e.preventDefault();
      if (st.step === 0) { Object.assign(st.brand, Object.fromEntries(new FormData(f))); st.step = 1; return paint(); }
      if (st.step === 1) {
        if (new Set(st.branches.map((b) => b.code)).size !== st.branches.length) return toast('Branch codes must be unique', 'bad');
        st.step = 2;
        return paint();
      }
      const fd = Object.fromEntries(new FormData(f));
      const subBtn = $('button.pri', f);
      if (subBtn) subBtn.disabled = true;
      try {
        const r = await api('/brands', { method: 'POST', body: { brand: { ...st.brand, region: st.brand.region || undefined, branches: st.branches }, confirm: { password: fd.pw, code: fd.code || undefined } } });
        m.close();
        toast(`${r.tenant.name} created with ${r.outlets.length} branches`, 'ok');
        const targetHash = `#/brands/${r.tenant.id}`;
        if (location.hash === targetHash) done?.();
        else location.hash = targetHash;
      } catch (err) {
        $('[data-err]', body).textContent = err.message;
        if (subBtn) subBtn.disabled = false;
      }
    };
  };
  paint();
}
