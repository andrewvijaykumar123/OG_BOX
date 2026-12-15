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
 * Accepts precomputed daily rollups for one branch from a trusted sync job. Every field is validated;
 * the tenant and branch must already exist, so a leaked ingest key can only overwrite rollups of branches
 * that are already registered.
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
  } else if (t.status === 'deleted' || t.status === 'archived' || t.status === 'erased')
    throw conflict('Tenant is closed');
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
        int(r.prepN ?? 0, `${at}.prepN`),
        int(r.prepSum ?? 0, `${at}.prepSum`),
        int(r.prepOk ?? 0, `${at}.prepOk`),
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

/**
 * Accepts a real-time operational event from the OG Box Relay Worker (order placed, status change, event booking).
 * Stores a live snapshot in `entities` (for Live Floor & Events views) and idempotently bumps `metrics_daily`.
 */
export async function ingestEvent(p, body) {
  const { tenantId, outletId, event } = body ?? {};
  if (typeof tenantId !== 'string' || typeof outletId !== 'string' || !event || typeof event !== 'object')
    throw validation('tenantId, outletId, and event are required');
  const id = String(event.id ?? '').slice(0, 60);
  if (!id) throw validation('event.id is required');
  const tenant = await p.db.first(`SELECT 1 AS ok FROM tenants WHERE id = ? AND status NOT IN ('archived', 'erased')`, [
    tenantId,
  ]);
  if (!tenant) throw validation('Unknown or inactive tenantId');
  const outlet = await p.db.first(
    `SELECT 1 AS ok FROM entities WHERE tenant_id = ? AND kind = 'outlet' AND id = ? AND deleted_at IS NULL`,
    [tenantId, outletId],
  );
  if (!outlet) throw validation('Unknown outletId');
  const rawTs = event.ts !== undefined ? Number(event.ts) : p.now();
  const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : p.now();
  const istDay = new Date(ts + 330 * 60000).toISOString().slice(0, 10);
  const now = toIso(p.now());
  const kind = event.type === 'event_booking' || event.type === 'event_status' ? 'event_booking' : 'order';
  const extId = `EXT-${id}`;
  const rawTotal = event.total !== undefined ? Number(event.total) : undefined;
  const rawDisc = event.disc !== undefined ? Number(event.disc) : undefined;
  if (rawTotal !== undefined && (!Number.isFinite(rawTotal) || rawTotal < 0)) throw validation('Invalid event.total');
  if (rawDisc !== undefined && (!Number.isFinite(rawDisc) || rawDisc < 0)) throw validation('Invalid event.disc');
  const existing = await p.db.first('SELECT version, data FROM entities WHERE tenant_id = ? AND kind = ? AND id = ?', [
    tenantId,
    kind,
    extId,
  ]);
  const prev = existing ? JSON.parse(existing.data) : {};
  const merged = {
    ...prev,
    id: extId,
    externalId: id,
    businessDate: prev.businessDate || istDay,
    status: event.status || prev.status || 'pending',
    channel: event.svc || prev.channel || 'dine',
    payMode: event.pay || prev.payMode || 'counter',
    total: rawTotal !== undefined ? Math.round(rawTotal * 100) : (prev.total ?? 0),
    discount: rawDisc !== undefined ? Math.round(rawDisc * 100) : (prev.discount ?? 0),
    items: Array.isArray(event.items) ? event.items : (prev.items ?? []),
    placedAt: prev.placedAt || ts,
    updatedAt: ts,
  };
  const stmts = [
    existing
      ? {
          sql: 'UPDATE entities SET version = version + 1, data = ?, updated_at = ? WHERE tenant_id = ? AND kind = ? AND id = ? AND version = ?',
          params: [JSON.stringify(merged), now, tenantId, kind, extId, existing.version],
        }
      : {
          sql: 'INSERT INTO entities (tenant_id, kind, id, outlet_id, version, data, created_at, updated_at) VALUES (?,?,?, ?,1,?,?,?)',
          params: [tenantId, kind, extId, outletId, JSON.stringify(merged), now, now],
        },
  ];
  if (kind === 'order' && prev.status !== merged.status) {
    const wasCompleted = prev.status === 'completed';
    const isCompleted = merged.status === 'completed';
    const isRejected = merged.status === 'rejected' || merged.status === 'cancelled';
    const wasRejected = prev.status === 'rejected' || prev.status === 'cancelled';
    let dOrd = 0;
    let dCan = 0;
    let dNet = 0;
    let dDisc = 0;
    if (!wasCompleted && isCompleted) {
      dOrd = 1;
      dNet = merged.total;
      dDisc = merged.discount;
    } else if (wasCompleted && isRejected) {
      dOrd = -1;
      dCan = 1;
      dNet = -(prev.total ?? 0);
      dDisc = -(prev.discount ?? 0);
    } else if (!wasRejected && isRejected) {
      dCan = 1;
    }
    if (dOrd || dCan || dNet || dDisc) {
      stmts.push({
        sql: `INSERT INTO metrics_daily (tenant_id, outlet_id, business_date, orders, cancelled, gross, discounts, net_sales, tax, takings, refunds, items, cust_new, cust_repeat, prep_n, prep_sum, prep_ok, by_channel, by_hour, by_method, top_items, updated_at)
              VALUES (?,?,?,?,?,?,?, ?,?,?,?,?,?,?,?,?,?, '{}','{}','{}','{}',?)
              ON CONFLICT(tenant_id, outlet_id, business_date) DO UPDATE SET
                orders = MAX(0, orders + excluded.orders),
                cancelled = MAX(0, cancelled + excluded.cancelled),
                gross = MAX(0, gross + excluded.gross),
                discounts = MAX(0, discounts + excluded.discounts),
                net_sales = MAX(0, net_sales + excluded.net_sales),
                takings = MAX(0, takings + excluded.takings),
                updated_at = excluded.updated_at`,
        params: [
          tenantId,
          outletId,
          merged.businessDate,
          dOrd,
          dCan,
          dNet + dDisc,
          dDisc,
          dNet,
          0,
          dNet,
          0,
          0,
          0,
          0,
          0,
          0,
          0,
          now,
        ],
      });
    }
  }
  const res = await p.db.batch(stmts);
  if (existing && res?.[0]?.changes === 0) throw validation('Concurrent event update; retry');
  return { ok: true, id: extId, status: merged.status };
}
