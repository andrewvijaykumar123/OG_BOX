import { conflict, notFound, validation } from '../kernel/errors.js';
import { toIso } from '../kernel/util.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const int = (v, path, max = 1e12) => {
  if (!Number.isInteger(v) || v < 0 || v > max) throw validation(`${path} must be a non-negative integer`);
  return v;
};
const dict = (v, path, valueOf) => {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 80)
    throw validation(`${path} must be a small object`);
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (!/^[\w.-]{1,60}$/.test(k)) throw validation(`${path} has an invalid key`);
    out[k] = valueOf(x, `${path}.${k}`);
  }
  return out;
};

/**
 * Accepts precomputed daily rollups for one branch from a trusted sync job (for example the Firestore bridge that feeds
 * the OG Box cafe into Ayini). Every field is validated; the tenant and branch must already exist, so a leaked ingest key
 * can only overwrite rollups of branches that are already registered.
 * @param {any} p platform @param {any} body
 */
export async function ingestRollups(p, body) {
  const { tenantId, outletId, rows } = body ?? {};
  if (typeof tenantId !== 'string' || typeof outletId !== 'string')
    throw validation('tenantId and outletId are required');
  if (!Array.isArray(rows) || !rows.length || rows.length > 400) throw validation('Send between 1 and 400 daily rows');
  const outlet = await p.db.first(
    "SELECT 1 AS x FROM entities WHERE tenant_id = ? AND kind = 'outlet' AND id = ? AND deleted_at IS NULL",
    [tenantId, outletId],
  );
  if (!outlet) throw notFound('Branch');
  const now = toIso(p.now());
  const t = await p.db.first('SELECT status FROM tenants WHERE id = ?', [tenantId]);
  if (!t) {
    const brand = await p.db.first("SELECT data FROM entities WHERE tenant_id = ? AND kind = 'brand' LIMIT 1", [
      tenantId,
    ]);
    const name = brand ? JSON.parse(brand.data).name : tenantId;
    await p.db.run(
      "INSERT OR IGNORE INTO tenants (id, name, slug, status, plan, demo, created_at, updated_at) VALUES (?,?,?,'active','starter',0,?,?)",
      [tenantId, name, tenantId, now, now],
    );
  } else if (t.status === 'deleted') throw conflict('Tenant is closed');
  const sql = `INSERT OR REPLACE INTO metrics_daily (tenant_id, outlet_id, business_date, orders, cancelled, gross, discounts, net_sales, tax, takings, refunds, items, cust_new, cust_repeat, prep_n, prep_sum, prep_ok, by_channel, by_hour, by_method, top_items, updated_at) VALUES (${'?,'.repeat(21)}?)`;
  const stmts = rows.map((r, i) => {
    const at = `rows[${i}]`;
    if (!DATE.test(r?.date ?? '')) throw validation(`${at}.date must be YYYY-MM-DD`);
    const byChannel = dict(r.byChannel, `${at}.byChannel`, (v, path) => ({
      o: int(v?.o, `${path}.o`),
      n: int(v?.n, `${path}.n`),
    }));
    const byHour = dict(r.byHour, `${at}.byHour`, (v, path) => int(v, path));
    const byMethod = dict(r.byMethod, `${at}.byMethod`, (v, path) => int(v, path));
    const top = dict(r.topItems, `${at}.topItems`, (v, path) => {
      if (!Array.isArray(v) || v.length < 2) throw validation(`${path} must be [qty, gross, name?]`);
      return [int(v[0], path), int(v[1], path), String(v[2] ?? '').slice(0, 60)];
    });
    return {
      sql,
      params: [
        tenantId,
        outletId,
        r.date,
        int(r.orders, `${at}.orders`),
        int(r.cancelled ?? 0, `${at}.cancelled`),
        int(r.gross ?? r.net, `${at}.gross`),
        int(r.discounts ?? 0, `${at}.discounts`),
        int(r.net, `${at}.net`),
        int(r.tax ?? 0, `${at}.tax`),
        int(r.takings ?? r.net, `${at}.takings`),
        int(r.refunds ?? 0, `${at}.refunds`),
        int(r.items ?? 0, `${at}.items`),
        int(r.custNew ?? 0, `${at}.custNew`),
        int(r.custRepeat ?? 0, `${at}.custRepeat`),
        0,
        0,
        0,
        JSON.stringify(byChannel),
        JSON.stringify(byHour),
        JSON.stringify(byMethod),
        JSON.stringify(top),
        now,
      ],
    };
  });
  await p.db.batch(stmts);
  return { stored: stmts.length };
}
