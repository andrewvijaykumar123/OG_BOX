import { validation } from '../kernel/errors.js';

const jparse = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
};

/** Build Kasavana-Smith Menu Engineering + Food Cost intel for a brand (works from native orders or metrics_daily). */
export async function menuIntel(p, insights, tenantId, q) {
  const b = await insights.brand(tenantId, q, { allItems: true });
  const rows = await p.db.all(
    "SELECT id, data FROM entities WHERE tenant_id = ? AND kind = 'menu_item' AND deleted_at IS NULL",
    [tenantId],
  );
  const catalog = new Map();
  for (const r of rows) {
    const d = jparse(r.data);
    catalog.set(r.id, d);
    if (d.externalSlug) catalog.set(d.externalSlug, d);
  }
  const items = b.topItems.map((it) => {
    const c = catalog.get(it.id);
    const estCostPct = c?.costPct ?? 32; // industry cafe benchmark if recipe COGS not yet mapped
    const unitPrice = it.qty ? Math.round(it.gross / it.qty) : (c?.price ?? 0);
    const cost = Math.round((it.gross * estCostPct) / 100);
    const margin = it.gross - cost;
    return { ...it, unitPrice, cost, margin, marginPct: it.gross ? Math.round((margin * 100) / it.gross) : 0 };
  });
  const avgQty = items.length ? items.reduce((a, x) => a + x.qty, 0) / items.length : 0;
  const avgMargin = items.length ? items.reduce((a, x) => a + (x.qty ? x.margin / x.qty : 0), 0) / items.length : 0;
  const classified = items.map((x) => {
    const hiPop = x.qty >= avgQty;
    const hiMar = (x.qty ? x.margin / x.qty : 0) >= avgMargin;
    const quad = hiPop && hiMar ? 'star' : hiPop ? 'plowhorse' : hiMar ? 'puzzle' : 'dog';
    return { ...x, quadrant: quad };
  });
  return {
    brand: b.brand,
    range: b.range,
    summary: {
      totalItems: classified.length,
      stars: classified.filter((x) => x.quadrant === 'star').length,
      plowhorses: classified.filter((x) => x.quadrant === 'plowhorse').length,
      puzzles: classified.filter((x) => x.quadrant === 'puzzle').length,
      dogs: classified.filter((x) => x.quadrant === 'dog').length,
      avgMarginPct: items.length ? Math.round(items.reduce((a, x) => a + x.marginPct, 0) / items.length) : 0,
    },
    items: classified,
  };
}

/** Channel P&L, Payment Gateway Fees & GST Liability summary. */
export async function financeSummary(p, insights, tenantId, q) {
  const b = await insights.brand(tenantId, q);
  const k = b.kpis;
  const channels = Object.entries(b.channel).map(([ch, v]) => {
    const estCogs = Math.round(v.net * 0.32);
    const estPkg = ch === 'deliver' ? v.orders * 1500 : ch === 'take' ? v.orders * 1000 : 0;
    const estPg = Math.round(v.net * 0.015);
    const contrib = v.net - estCogs - estPkg - estPg;
    return {
      channel: ch,
      orders: v.orders,
      net: v.net,
      estCogs,
      estPkg,
      estPg,
      contrib,
      marginBps: v.net ? Math.round((contrib * 10000) / v.net) : 0,
    };
  });
  return {
    brand: b.brand,
    range: b.range,
    kpis: k,
    channels,
    methods: b.method,
    gstSummary: {
      taxable: k.net,
      tax: k.tax,
      cgst: Math.round(k.tax / 2),
      sgst: k.tax - Math.round(k.tax / 2),
      discounts: k.discounts,
      refunds: k.refunds,
    },
  };
}

/** TallyPrime XML export for a brand's daily sales vouchers. */
export async function tallyExport(p, insights, tenantId, q) {
  const f = await financeSummary(p, insights, tenantId, q);
  const escXml = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const dateStr = f.range.to.replace(/-/g, '');
  const netRs = (f.kpis.net / 100).toFixed(2);
  const taxRs = (f.kpis.tax / 100).toFixed(2);
  const taxableRs = (f.gstSummary.taxable / 100).toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>
    <TALLYMESSAGE xmlns:UDF="TallyUDF">
      <VOUCHER VCHTYPE="Sales" ACTION="Create">
        <DATE>${dateStr}</DATE>
        <NARRATION>${escXml(f.brand.name)} Consolidated Sales (${f.range.from} to ${f.range.to})</NARRATION>
        <VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Cash &amp; Bank Collections</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${netRs}</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Food &amp; Beverage Sales</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${taxableRs}</AMOUNT></ALLLEDGERENTRIES.LIST>
        <ALLLEDGERENTRIES.LIST><LEDGERNAME>Output GST</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${taxRs}</AMOUNT></ALLLEDGERENTRIES.LIST>
      </VOUCHER>
    </TALLYMESSAGE>
  </REQUESTDATA></IMPORTDATA></BODY>
</ENVELOPE>`;
}

/** Customer 360 / RFM cohorts & active coupon summary. */
export async function growthSummary(p, insights, tenantId, q) {
  const b = await insights.brand(tenantId, q);
  const custCountRow = await p.db.first(
    "SELECT COUNT(*) AS n FROM entities WHERE tenant_id = ? AND kind = 'customer' AND deleted_at IS NULL",
    [tenantId],
  );
  const couponRows = await p.db.all(
    "SELECT id, data FROM entities WHERE tenant_id = ? AND kind = 'coupon' AND deleted_at IS NULL LIMIT 50",
    [tenantId],
  );
  return {
    brand: b.brand,
    range: b.range,
    kpis: b.kpis,
    series: b.series.map((s) => ({ d: s.d, net: s.net, orders: s.orders })),
    customersTracked: Number(custCountRow?.n ?? 0),
    coupons: couponRows.map((r) => ({ id: r.id, ...jparse(r.data) })),
  };
}

/** Events & Catering bookings summary. */
export async function eventsSummary(p, insights, tenantId) {
  const brandRow = await p.tenants.require(tenantId);
  const rows = await p.db.all(
    "SELECT id, outlet_id, data, updated_at FROM entities WHERE tenant_id = ? AND kind = 'event_booking' AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 100",
    [tenantId],
  );
  const bookings = rows.map((r) => ({ id: r.id, outletId: r.outlet_id, ...jparse(r.data), updatedAt: r.updated_at }));
  const totalValue = bookings.reduce((a, x) => a + Number(x.total || 0), 0);
  return {
    brand: brandRow || { id: tenantId, name: tenantId },
    totalBookings: bookings.length,
    confirmed: bookings.filter((x) => x.status === 'confirmed').length,
    pending: bookings.filter((x) => x.status === 'pending' || x.status === 'requested').length,
    totalValue,
    bookings,
  };
}

/** Deterministic "Ask Ayini" Q&A backed by live portfolio/brand data (zero hallucination). */
export async function askAyini(p, insights, question, q = {}) {
  const text = String(question || '')
    .trim()
    .toLowerCase();
  if (!text) throw validation('Ask a question about sales, branches, dishes, or forecast');
  const pf = await insights.portfolio(q);
  const topBrand = pf.brands[0];
  const topBranch = pf.branches[0];
  const worstBranch = [...pf.branches].sort((a, b) => a.health.score - b.health.score)[0];
  const fmt = (paise) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;
  if (/dish|item|menu|sell|popular|top/.test(text) && topBrand) {
    const b = await insights.brand(topBrand.id, q);
    const top3 = b.topItems
      .slice(0, 3)
      .map((i, idx) => `${idx + 1}. ${i.name} (${i.qty} sold · ${fmt(i.gross)})`)
      .join('\n');
    return {
      answer: `Top selling items for ${topBrand.name} (${pf.range.from} to ${pf.range.to}):\n${top3 || 'No item data yet.'}`,
      metrics: b.topItems.slice(0, 5),
    };
  }
  if (/forecast|predict|outlook|next|month|week/.test(text)) {
    const fcSum = pf.forecast.reduce((a, x) => a + x.net, 0);
    return {
      answer: `14-day projected portfolio net sales: ${fmt(fcSum)} (avg ${fmt(Math.round(fcSum / Math.max(1, pf.forecast.length)))}/day).`,
      metrics: pf.forecast,
    };
  }
  if (/cancel|refund|leak|problem|alert|worst|health/.test(text)) {
    return {
      answer: `Portfolio refund rate is ${(pf.kpis.refundBps / 100).toFixed(2)}% and cancel rate is ${(pf.kpis.cancelBps / 100).toFixed(2)}%. Lowest health branch: ${worstBranch ? `${worstBranch.name} (${worstBranch.health.score}/100)` : 'N/A'}.`,
      metrics: { refundBps: pf.kpis.refundBps, cancelBps: pf.kpis.cancelBps, worstBranch },
    };
  }
  return {
    answer: `Portfolio (${pf.range.from} to ${pf.range.to}): ${fmt(pf.kpis.net)} net sales across ${pf.kpis.orders.toLocaleString('en-IN')} orders (avg bill ${fmt(pf.kpis.aov)}, repeat rate ${(pf.kpis.repeatBps / 100).toFixed(1)}%). Top branch: ${topBranch ? `${topBranch.name} (${fmt(topBranch.net)})` : 'N/A'}.`,
    metrics: pf.kpis,
  };
}
