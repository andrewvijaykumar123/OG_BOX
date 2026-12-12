import { api, can } from './api.js';
import { views } from './views.js';
import { html, raw, esc, mount, $, inr, inrFull, num, pct, wireFx, toast, modal, save, CHANNEL, METHOD } from './ui.js';

const STATUS_CHIP = { pending: 'warn', accepted: 'info', cooking: 'warn', ready: 'ok', out: 'info', completed: 'ok', rejected: 'bad', confirmed: 'ok' };
const QUAD_CHIP = { star: 'ok', plowhorse: 'info', puzzle: 'warn', dog: 'bad' };
const QUAD_TIP = { star: 'High popularity & high margin — protect & feature', plowhorse: 'Popular but lower margin — test price bump or portioning', puzzle: 'High margin, low volume — promote via combos & badges', dog: 'Low volume & low margin — review or archive' };

async function pickBrand(root, query, onPick) {
  const brands = (await api('/brands')).brands;
  if (!brands.length) {
    mount(root, html`<div class="card"><p class="mute">No brands onboarded yet.</p></div>`);
    return null;
  }
  const cur = brands.find((b) => b.id === query.get('brand'))?.id || brands[0].id;
  return {
    brands,
    cur,
    bar: `<div class="card rise" style="margin-bottom:16px;display:flex;gap:12px;align-items:center;flex-wrap:wrap"><b>Brand</b><select class="in" data-brand style="width:auto;min-width:200px" aria-label="Select brand">${brands.map((b) => `<option value="${esc(b.id)}" ${b.id === cur ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></div>`,
    wire(el) {
      $('[data-brand]', el)?.addEventListener('change', (e) => onPick(e.target.value));
    },
  };
}

const rangeQs = (days) => {
  const c = sessionStorage.getItem('ayini.customRange');
  if (c) {
    const [from, to] = c.split(':');
    if (from && to) return `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  }
  return `days=${days}`;
};

const skelGrid = () => '<div class="view"><div class="grid g-kpi"><div class="card skel" style="height:108px"></div><div class="card skel" style="height:108px"></div><div class="card skel" style="height:108px"></div><div class="card skel" style="height:108px"></div></div><div class="card skel" style="height:260px;margin-top:16px"></div></div>';

views.live = async ({ root, setTitle, onClean, isStale }) => {
  setTitle('Live pulse', 'Real-time today operations & kitchen status (auto-refreshes every 15s)');
  mount(root, raw(skelGrid()));
  let pollErr = false;
  const load = async () => {
    const d = await api('/live', { fresh: true });
    if (isStale?.()) return;
    pollErr = false;
    const diff = d.baselineNet ? Math.round(((d.todayNet - d.baselineNet) * 10000) / d.baselineNet) : null;
    mount(root, html`<div class="view">
      <div class="grid g-kpi">
        <div class="card kpi hero rise" style="--i:0"><div class="l">Today's net sales (${d.today})</div><div class="v num">${inrFull(d.todayNet ?? 0)}</div><div class="l">${diff === null ? 'No 4-wk baseline yet' : `${diff >= 0 ? '+' : ''}${(diff / 100).toFixed(1)}% vs 4-wk same-weekday avg (${inr(d.baselineNet ?? 0)})`}</div></div>
        <div class="card kpi rise" style="--i:1"><div class="l">Completed today</div><div class="v num">${num(d.todayOrders ?? 0)}</div><div class="l">baseline avg ${num(d.baselineOrders ?? 0)}</div></div>
        <div class="card kpi rise" style="--i:2"><div class="l">Active in kitchen / out</div><div class="v num">${num(d.activeCount ?? 0)}</div><div class="l">pending ${d.counts?.pending ?? 0} · cooking ${d.counts?.cooking ?? 0} · ready ${d.counts?.ready ?? 0}</div></div>
        <div class="card kpi rise" style="--i:3"><div class="l">Rejected / cancelled</div><div class="v num">${num(d.todayCancelled ?? 0)}</div><div class="l">today IST</div></div>
      </div>
      <div class="card rise" style="margin-top:16px"><h3>Live order stream<span class="sp"></span><span class="chip info" data-live-state><i class="dot"></i>Live</span></h3>${raw(d.orders.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Live orders"><table class="tbl"><thead><tr><th class="l">Order</th><th>Status</th><th>Channel</th><th>Payment</th><th>Amount</th><th>Updated</th></tr></thead><tbody>${d.orders.map((o) => `<tr><td class="num">${esc(o.id)}</td><td><span class="chip ${STATUS_CHIP[o.status] || ''}">${esc(o.status)}</span></td><td>${esc(CHANNEL[o.channel] || o.channel)}</td><td>${esc(METHOD[o.payMode] || o.payMode)}</td><td class="num">${inrFull(o.total ?? 0)}</td><td class="num">${new Date(o.updatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute" style="margin-top:8px">No live events received today yet. Orders appear here in real time as they are placed and updated.</p>')}</div>
    </div>`);
    wireFx(root);
  };
  await load();
  const id = setInterval(() => load().catch(() => {
    if (isStale?.() || pollErr) return;
    pollErr = true;
    const badge = $('[data-live-state]', root);
    if (badge) { badge.className = 'chip warn'; badge.textContent = 'Reconnecting…'; }
  }), 15_000);
  onClean?.(() => clearInterval(id));
};

views.menuIntel = async ({ root, days, query, setTitle }) => {
  setTitle('Menu engineering', 'Kasavana-Smith 4-quadrant popularity vs contribution margin');
  mount(root, raw(skelGrid()));
  const pb = await pickBrand(root, query, (id) => (location.hash = `/menuIntel?brand=${encodeURIComponent(id)}`));
  if (!pb) return;
  const d = await api(`/brands/${encodeURIComponent(pb.cur)}/menu-intel?${rangeQs(days)}`);
  mount(root, html`<div class="view">${raw(pb.bar)}
    <div class="grid g-kpi">
      <div class="card kpi hero rise"><div class="l">Stars (High Pop · High Margin)</div><div class="v num">${d.summary.stars ?? 0}</div><div class="l">feature &amp; protect</div></div>
      <div class="card kpi rise"><div class="l">Plowhorses (Popular · Lower Margin)</div><div class="v num">${d.summary.plowhorses ?? 0}</div><div class="l">test price optimization</div></div>
      <div class="card kpi rise"><div class="l">Puzzles (High Margin · Low Vol)</div><div class="v num">${d.summary.puzzles ?? 0}</div><div class="l">promote via combos</div></div>
      <div class="card kpi rise"><div class="l">Dogs (Low Vol · Low Margin)</div><div class="v num">${d.summary.dogs ?? 0}</div><div class="l">avg margin ${d.summary.avgMarginPct ?? 0}%</div></div>
    </div>
    <div class="card rise" style="margin-top:16px"><h3>Dish matrix · ${d.range.from} to ${d.range.to}</h3>${raw(d.items.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Menu engineering"><table class="tbl"><thead><tr><th class="l">Dish</th><th>Quadrant</th><th>Qty sold</th><th>Revenue</th><th>Est. COGS</th><th>Contribution</th><th>Margin</th></tr></thead><tbody>${d.items.map((x) => `<tr><td><b>${esc(x.name)}</b><div class="mute" style="font-size:11px">${esc(QUAD_TIP[x.quadrant])}</div></td><td><span class="chip ${QUAD_CHIP[x.quadrant]}">${esc(x.quadrant)}</span></td><td class="num">${num(x.qty)}</td><td class="num">${inrFull(x.gross)}</td><td class="num">${inrFull(x.cost)}</td><td class="num">${inrFull(x.margin)}</td><td class="num">${x.marginPct}%</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute">No item sales in this window.</p>')}</div>
  </div>`);
  pb.wire(root);
  wireFx(root);
};

views.finance = async ({ root, days, query, setTitle }) => {
  setTitle('Finance & P&L', 'Channel unit economics, GST liability and TallyPrime export');
  mount(root, raw(skelGrid()));
  const pb = await pickBrand(root, query, (id) => (location.hash = `/finance?brand=${encodeURIComponent(id)}`));
  if (!pb) return;
  const d = await api(`/brands/${encodeURIComponent(pb.cur)}/finance?${rangeQs(days)}`);
  mount(root, html`<div class="view">${raw(pb.bar)}
    <div class="grid g-kpi">
      <div class="card kpi hero rise"><div class="l">Net sales</div><div class="v num">${inrFull(d.kpis.net ?? 0)}</div><div class="l">${d.range.from} to ${d.range.to}</div></div>
      <div class="card kpi rise"><div class="l">Taxable value</div><div class="v num">${inrFull(d.gstSummary.taxable ?? 0)}</div><div class="l">ex-GST</div></div>
      <div class="card kpi rise"><div class="l">Output GST</div><div class="v num">${inrFull(d.gstSummary.tax ?? 0)}</div><div class="l">CGST ${inr(d.gstSummary.cgst ?? 0)} · SGST ${inr(d.gstSummary.sgst ?? 0)}</div></div>
      <div class="card kpi rise"><div class="l">Discounts &amp; refunds</div><div class="v num">${inrFull((d.gstSummary.discounts ?? 0) + (d.gstSummary.refunds ?? 0))}</div><div class="l">disc ${inr(d.gstSummary.discounts ?? 0)} · ref ${inr(d.gstSummary.refunds ?? 0)}</div></div>
    </div>
    <div class="card rise" style="margin-top:16px"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px"><h3>Channel contribution P&amp;L</h3><span class="sp"></span>${can('export') ? raw('<button class="btn pri" data-tally>Download TallyPrime XML</button>') : ''}</div>
      ${raw(d.channels.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Channel P&L"><table class="tbl"><thead><tr><th class="l">Channel</th><th>Orders</th><th>Net sales</th><th>Est. COGS (32%)</th><th>Packaging</th><th>PG fees</th><th>Contribution</th><th>Margin</th></tr></thead><tbody>${d.channels.map((c) => `<tr><td>${esc(CHANNEL[c.channel] || c.channel)}</td><td class="num">${num(c.orders)}</td><td class="num">${inrFull(c.net)}</td><td class="num">${inrFull(c.estCogs)}</td><td class="num">${inrFull(c.estPkg)}</td><td class="num">${inrFull(c.estPg)}</td><td class="num"><b>${inrFull(c.contrib)}</b></td><td class="num">${pct(c.marginBps)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute">No channel orders recorded in this window.</p>')}</div>
  </div>`);
  pb.wire(root);
  $('[data-tally]', root)?.addEventListener('click', async () => {
    try {
      const blob = await api(`/brands/${encodeURIComponent(pb.cur)}/exports/tally?${rangeQs(days)}`, { fresh: true });
      save(blob, `tally-${pb.cur}-${d.range.to}.xml`);
      toast('TallyPrime XML downloaded', 'ok');
    } catch (e) { toast(e.message, 'bad'); }
  });
  wireFx(root);
};

views.growth = async ({ root, days, query, setTitle }) => {
  setTitle('Customers & growth', 'Retention cohorts, repeat rate and active promotions');
  mount(root, raw(skelGrid()));
  const pb = await pickBrand(root, query, (id) => (location.hash = `/growth?brand=${encodeURIComponent(id)}`));
  if (!pb) return;
  const d = await api(`/brands/${encodeURIComponent(pb.cur)}/growth?${rangeQs(days)}`);
  mount(root, html`<div class="view">${raw(pb.bar)}
    <div class="grid g-kpi">
      <div class="card kpi hero rise"><div class="l">Repeat customer rate</div><div class="v num">${pct(d.kpis.repeatBps ?? 0)}</div><div class="l">${num(d.kpis.custRepeat ?? 0)} repeat · ${num(d.kpis.custNew ?? 0)} new</div></div>
      <div class="card kpi rise"><div class="l">Average order value</div><div class="v num">${inrFull(d.kpis.aov ?? 0)}</div><div class="l">${num(d.kpis.orders ?? 0)} completed orders</div></div>
      <div class="card kpi rise"><div class="l">CRM profiles</div><div class="v num">${num(d.customersTracked ?? 0)}</div><div class="l">encrypted vault records</div></div>
      <div class="card kpi rise"><div class="l">Active coupons</div><div class="v num">${num(d.coupons.length)}</div><div class="l">platform promotions</div></div>
    </div>
    <div class="card rise" style="margin-top:16px"><h3>Promotions &amp; automated retention</h3>${raw(d.coupons.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Active coupons"><table class="tbl"><thead><tr><th class="l">Code</th><th>Type</th><th>Value</th><th>Status</th></tr></thead><tbody>${d.coupons.map((c) => `<tr><td class="num">${esc(c.code || c.id)}</td><td>${esc(c.type || 'promo')}</td><td class="num">${esc(String(c.value ?? ''))}</td><td><span class="chip ok">${esc(c.status || 'active')}</span></td></tr>`).join('')}</tbody></table></div>` : '<p class="mute" style="margin-top:8px">Daily repeat vs new cohorts are tracked automatically. Configure WhatsApp win-back playbooks in Communications to re-engage 30-day dormant guests.</p>')}</div>
  </div>`);
  pb.wire(root);
  wireFx(root);
};

views.events = async ({ root, query, setTitle }) => {
  setTitle('Events & catering', 'Party bookings, deposits and inquiry pipeline');
  mount(root, raw(skelGrid()));
  const pb = await pickBrand(root, query, (id) => (location.hash = `/events?brand=${encodeURIComponent(id)}`));
  if (!pb) return;
  const d = await api(`/brands/${encodeURIComponent(pb.cur)}/events`);
  mount(root, html`<div class="view">${raw(pb.bar)}
    <div class="grid g-kpi">
      <div class="card kpi hero rise"><div class="l">Total event value</div><div class="v num">${inrFull(d.totalValue ?? 0)}</div><div class="l">${num(d.totalBookings ?? 0)} bookings tracked</div></div>
      <div class="card kpi rise"><div class="l">Confirmed</div><div class="v num">${num(d.confirmed ?? 0)}</div><div class="l">locked dates</div></div>
      <div class="card kpi rise"><div class="l">Pending requests</div><div class="v num">${num(d.pending ?? 0)}</div><div class="l">awaiting confirmation</div></div>
    </div>
    <div class="card rise" style="margin-top:16px"><h3>Event bookings</h3>${raw(d.bookings.length ? `<div class="scroll" tabindex="0" role="region" aria-label="Event bookings"><table class="tbl"><thead><tr><th class="l">Booking ID</th><th>Status</th><th>Date</th><th>Amount</th></tr></thead><tbody>${d.bookings.map((b) => `<tr><td class="num">${esc(b.externalId || b.id)}</td><td><span class="chip ${STATUS_CHIP[b.status] || ''}">${esc(b.status || 'pending')}</span></td><td class="num">${esc(b.businessDate || '')}</td><td class="num">${inrFull(b.total || 0)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="mute" style="margin-top:8px">No event bookings synced yet. New bookings from Storefront appear here automatically.</p>')}</div>
  </div>`);
  pb.wire(root);
  wireFx(root);
};

export function openAskAyini(days = 30) {
  const m = modal(html`<h2>Ask Ayini</h2><p class="mute">Deterministic answers backed by live portfolio &amp; branch metrics.</p>
    <form data-f style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap"><input class="in" name="q" required style="flex:1;min-width:200px" placeholder="e.g. What are our top selling dishes? or 14-day forecast?" aria-label="Ask Ayini"><button class="btn pri">Ask</button></form>
    <div data-ans class="card" style="margin-top:14px;display:none;white-space:pre-line;line-height:1.6"></div>
    <div class="acts"><button type="button" class="btn" data-x>Close</button></div>`);
  $('[data-x]', m.el).onclick = m.close;
  $('[data-f]', m.el).onsubmit = async (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (!q) return;
    const btn = $('button', e.target);
    const ans = $('[data-ans]', m.el);
    btn.disabled = true;
    ans.style.display = 'block';
    ans.textContent = 'Analyzing metrics…';
    try {
      const r = await api(`/ai/query?${rangeQs(days)}`, { method: 'POST', body: { question: q } });
      ans.textContent = r.answer;
    } catch (err) {
      ans.textContent = `Error: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  };
}
