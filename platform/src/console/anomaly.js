import { newId, toIso } from '../kernel/util.js';

const DAY = 86_400_000;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};

export const inr = (paise) => {
  const r = paise / 100;
  if (Math.abs(r) >= 1e7) return `₹${(r / 1e7).toFixed(2)} Cr`;
  if (Math.abs(r) >= 1e5) return `₹${(r / 1e5).toFixed(2)} L`;
  return `₹${Math.round(r).toLocaleString('en-IN')}`;
};
const pctText = (bps) => (bps === null ? 'new' : `${bps >= 0 ? '+' : ''}${(bps / 100).toFixed(1)}%`);

/**
 * Robust anomaly detection on the daily rollups. A branch-day is compared with the same weekday over the previous
 * 8 weeks using the median and MAD, so a single outlier week cannot hide or fake a problem. Alerts are de-duplicated by
 * (tenant, branch, kind, day) so a scan can be repeated safely.
 */
export class Anomalies {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  /** Scan the last `lookbackDays` days ending at the newest data date. Returns the number of new alerts. */
  async scan({ lookbackDays = 3, tenantId } = /** @type {any} */ ({})) {
    const last = (await this.p.db.first('SELECT MAX(business_date) AS d FROM metrics_daily'))?.d;
    if (!last) return 0;
    const from = addDays(last, -(lookbackDays - 1) - 56);
    const rows = await this.p.db.all(
      `SELECT * FROM metrics_daily WHERE business_date BETWEEN ? AND ?${tenantId ? ' AND tenant_id = ?' : ''}
       AND tenant_id IN (SELECT id FROM tenants WHERE status = 'active')`,
      tenantId ? [from, last, tenantId] : [from, last],
    );
    const names = new Map(
      (await this.p.db.all("SELECT id, data FROM entities WHERE kind = 'outlet'")).map((r) => [
        r.id,
        JSON.parse(r.data).name,
      ]),
    );
    const groups = new Map();
    for (const r of rows) {
      const key = `${r.tenant_id}|${r.outlet_id}`;
      (groups.get(key) ?? groups.set(key, []).get(key)).push(r);
    }
    let created = 0;
    const push = async (r, kind, severity, message, data) => {
      const res = await this.p.db.run(
        'INSERT OR IGNORE INTO alerts (id, tenant_id, outlet_id, kind, severity, day, message, data, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [
          newId('ALT', 10),
          r.tenant_id,
          r.outlet_id,
          kind,
          severity,
          r.business_date,
          message,
          JSON.stringify(data),
          toIso(this.p.now()),
        ],
      );
      created += res.changes;
    };
    for (const list of groups.values()) {
      for (const r of list.filter((x) => x.business_date > addDays(last, -lookbackDays))) {
        const wk = new Date(`${r.business_date}T00:00:00Z`).getUTCDay();
        const hist = list
          .filter((x) => x.business_date < r.business_date && x.business_date >= addDays(r.business_date, -56))
          .filter((x) => new Date(`${x.business_date}T00:00:00Z`).getUTCDay() === wk && x.orders > 0);
        const who = names.get(r.outlet_id) ?? r.outlet_id;
        if (hist.length >= 4) {
          const vals = hist.map((x) => x.net_sales);
          const med = median(vals);
          const mad = median(vals.map((v) => Math.abs(v - med))) || med * 0.1 || 1;
          const z = (r.net_sales - med) / (1.4826 * mad);
          const dropBps = med ? Math.round(((r.net_sales - med) * 10000) / med) : 0;
          if (r.orders === 0)
            await push(
              r,
              'no_sales',
              'critical',
              `${who} recorded no sales on ${r.business_date}; it normally makes ${inr(med)}.`,
              { med },
            );
          else if (z < -2.5 && dropBps < -2000)
            await push(
              r,
              'sales_drop',
              z < -4 || dropBps < -4000 ? 'critical' : 'warning',
              `${who} sold ${inr(r.net_sales)} on ${r.business_date}, ${pctText(dropBps)} against a typical ${inr(med)}.`,
              { med, z: Math.round(z * 10) / 10 },
            );
          else if (z > 3.5 && dropBps > 3000)
            await push(
              r,
              'sales_surge',
              'info',
              `${who} outperformed: ${inr(r.net_sales)} on ${r.business_date} (${pctText(dropBps)}).`,
              { med },
            );
        }
        if (r.orders >= 10 && r.takings && (r.refunds * 10000) / r.takings > 500)
          await push(
            r,
            'refund_spike',
            'warning',
            `${who}: refunds were ${((r.refunds * 100) / r.takings).toFixed(1)}% of takings on ${r.business_date}.`,
            {},
          );
        if (r.prep_n >= 10 && (r.prep_ok * 10000) / r.prep_n < 6000)
          await push(
            r,
            'slow_kitchen',
            'warning',
            `${who}: only ${Math.round((r.prep_ok * 100) / r.prep_n)}% of orders met the prep target on ${r.business_date}.`,
            {},
          );
        if (r.gross && (r.discounts * 10000) / r.gross > 1800)
          await push(
            r,
            'heavy_discounting',
            'warning',
            `${who}: discounts reached ${((r.discounts * 100) / r.gross).toFixed(1)}% of gross on ${r.business_date}.`,
            {},
          );
      }
    }
    return created;
  }

  async list({ status = 'open', tenantId, limit = 100 } = /** @type {any} */ ({})) {
    const args = /** @type {any[]} */ ([status]);
    let sql = 'SELECT a.*, t.name AS brand FROM alerts a JOIN tenants t ON t.id = a.tenant_id WHERE a.status = ?';
    if (tenantId) {
      sql += ' AND a.tenant_id = ?';
      args.push(tenantId);
    }
    sql += " ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.day DESC LIMIT ?";
    args.push(Math.min(500, limit));
    const outlets = new Map(
      (await this.p.db.all("SELECT id, data FROM entities WHERE kind = 'outlet'")).map((r) => [
        r.id,
        JSON.parse(r.data).name,
      ]),
    );
    return (await this.p.db.all(sql, args)).map((a) => ({
      id: a.id,
      tenantId: a.tenant_id,
      brand: a.brand,
      outletId: a.outlet_id,
      branch: outlets.get(a.outlet_id) ?? '',
      kind: a.kind,
      severity: a.severity,
      day: a.day,
      message: a.message,
      status: a.status,
    }));
  }

  async acknowledge(id) {
    const r = await this.p.db.run("UPDATE alerts SET status = 'acknowledged' WHERE id = ? AND status = 'open'", [id]);
    return r.changes === 1;
  }
}

const CHANNELS = { dine: 'Dine-in', take: 'Takeaway', deliver: 'Delivery', qr: 'QR ordering' };

/** Plain-English highlights from a portfolio payload. Deterministic templates: no model calls, no token spend. */
export function narrate(pf) {
  const out = [];
  const k = pf.kpis;
  if (!k.orders) return ['No completed orders in this period yet.'];
  out.push(
    `Net sales were ${inr(k.net)} across ${k.orders.toLocaleString('en-IN')} orders (${pctText(pf.deltas.net)} vs the previous ${pf.range.days} days), with an average bill of ${inr(k.aov)}.`,
  );
  const top = pf.brands[0];
  if (top) out.push(`${top.name} leads with ${inr(top.net)}, ${(top.shareBps / 100).toFixed(0)}% of portfolio sales.`);
  const grow = [...pf.brands]
    .filter((b) => b.growthBps !== null && b.net > 0)
    .sort((a, b) => b.growthBps - a.growthBps);
  if (grow.length > 1) {
    const [hi, lo] = [grow[0], grow.at(-1)];
    out.push(
      hi.growthBps >= 0
        ? `${hi.name} is growing fastest (${pctText(hi.growthBps)}); ${lo.name} needs attention (${pctText(lo.growthBps)}).`
        : `${hi.name} is holding up best (${pctText(hi.growthBps)}); ${lo.name} is slipping the most (${pctText(lo.growthBps)}).`,
    );
  }
  const best = pf.branches[0];
  const worst = [...pf.branches].filter((b) => b.orders > 0).sort((a, b) => a.health.score - b.health.score)[0];
  if (best) out.push(`Best branch: ${best.name} (${best.brand}) at ${inr(best.net)}.`);
  if (worst && worst.health.score < 60)
    out.push(
      `Lowest health: ${worst.name} (${worst.brand}) scores ${worst.health.score}/100; check kitchen speed and refunds.`,
    );
  let peak = { v: 0, wk: 0, h: 0 };
  pf.heat.forEach((row, wk) => row.forEach((v, h) => v > peak.v && (peak = { v, wk, h })));
  if (peak.v)
    out.push(
      `Peak trading is ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][peak.wk]} around ${peak.h % 12 || 12}${peak.h < 12 ? 'am' : 'pm'}.`,
    );
  const ch = Object.entries(pf.channel).sort((a, b) => b[1].net - a[1].net)[0];
  if (ch)
    out.push(
      `${CHANNELS[ch[0]] ?? ch[0]} is the largest channel at ${Math.round((ch[1].net * 100) / (k.net || 1))}% of sales.`,
    );
  const fc = pf.forecast.reduce((a, x) => a + x.net, 0);
  if (fc) out.push(`The next 14 days are projected at about ${inr(fc)} in net sales.`);
  return out;
}
