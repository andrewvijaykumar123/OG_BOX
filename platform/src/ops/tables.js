import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { hmacHex, newId, safeEqual } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';

const tableSchema = s.obj({
  code: s.str({ min: 1, max: 10, re: /^[A-Za-z0-9-]+$/ }),
  area: s.str({ max: 30 }),
  seats: s.int({ min: 1, max: 40 }),
  x: s.opt(s.int({ min: 0, max: 10000 })),
  y: s.opt(s.int({ min: 0, max: 10000 })),
});

/** Floor map, per-table QR codes and table sessions (open, merge, transfer). */
export class Tables {
  /** @param {import('../kernel/repo.js').Repo} repo @param {{ qrSecret: string, publicBase: string }} cfg */
  constructor(repo, cfg) {
    this.repo = repo;
    this.cfg = cfg;
  }

  async create(ctx, outletId, input) {
    requirePerm(ctx, 'tables.manage', outletId);
    const d = parse(tableSchema, input);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'table',
      { ...d, status: 'free', mergedInto: null },
      { id: newId('TBL'), outletId, unique: [['table-code', `${outletId}:${d.code}`]], audit: 'table.create' },
    );
    await tx.commit();
    return e;
  }

  floor(ctx, outletId) {
    requirePerm(ctx, 'tables.read', outletId);
    return this.repo.listAll(ctx, 'table', { outletId });
  }

  /** QR payload for a table. The signature binds tenant, outlet and table so URLs cannot be forged or re-pointed. */
  async qrUrl(ctx, table) {
    const sig = await hmacHex(this.cfg.qrSecret, `${ctx.tenantId}|${table.outletId}|${table.id}`);
    return `${this.cfg.publicBase}/t/${ctx.tenantId}/${table.outletId}/${table.id}?s=${sig.slice(0, 32)}`;
  }

  /** Verify a scanned QR and return the table (tenant comes from the URL, then is re-checked in storage). */
  async resolveQr(ctx, outletId, tableId, sig) {
    const want = (await hmacHex(this.cfg.qrSecret, `${ctx.tenantId}|${outletId}|${tableId}`)).slice(0, 32);
    if (!safeEqual(want, sig ?? '')) throw forbidden('Invalid table QR');
    const t = await this.repo.get(ctx, 'table', tableId);
    if (!t || t.outletId !== outletId) throw forbidden('Invalid table QR');
    return t;
  }

  /** Open a dining session on a free table (or return the open one for QR re-scans). */
  async openSession(ctx, tableId, { guests = 1, source = 'captain' } = /** @type {any} */ ({})) {
    const t = await this.repo.require(ctx, 'table', tableId);
    requirePerm(ctx, source === 'qr' ? 'orders.create' : 'tables.update', t.outletId ?? undefined);
    if (t.data.mergedInto) throw conflict('Table is merged into another table', { into: t.data.mergedInto });
    if (t.data.status !== 'free') {
      const open = await this.repo.list(ctx, 'table_session', {
        outletId: t.outletId ?? undefined,
        where: { tableId, status: 'open' },
        limit: 1,
      });
      if (open.items[0]) return open.items[0];
      throw conflict('Table is not free', { status: t.data.status });
    }
    if (!Number.isInteger(guests) || guests < 1 || guests > 40) throw validation('Invalid guest count');
    const tx = this.repo.tx(ctx);
    const sess = tx.insert(
      'table_session',
      {
        tableId,
        tableIds: [tableId],
        status: 'open',
        guests,
        source,
        openedBy: ctx.actor.id,
        openedAt: new Date(ctx.now()).toISOString(),
        orderIds: [],
      },
      { id: newId('SES'), outletId: t.outletId, unique: [['session-open-table', tableId]] },
    );
    tx.update(t, { status: 'occupied', sessionId: sess.id });
    await tx.commit();
    return sess;
  }

  async #freeTables(tx, ctx, tableIds) {
    for (const id of tableIds) {
      const t = await this.repo.require(ctx, 'table', id);
      tx.update(t, { status: 'free', sessionId: null, mergedInto: null });
    }
  }

  /** Close a session once every order is settled. Releases the unique open-session key. */
  async closeSession(ctx, sessionId) {
    const sess = await this.repo.require(ctx, 'table_session', sessionId);
    requirePerm(ctx, 'tables.update', sess.outletId ?? undefined);
    if (sess.data.status !== 'open') throw conflict('Session is not open');
    const tx = this.repo.tx(ctx);
    tx.update(
      sess,
      { status: 'closed', closedAt: new Date(ctx.now()).toISOString() },
      { audit: 'table.session.close' },
    );
    await this.#freeTables(tx, ctx, sess.data.tableIds);
    for (const id of sess.data.tableIds)
      tx.raw({
        sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'session-open-table' AND key = ?",
        params: [ctx.tenantId, id],
      });
    await tx.commit();
  }

  /** Move a running session to another free table. */
  async transfer(ctx, sessionId, toTableId) {
    const sess = await this.repo.require(ctx, 'table_session', sessionId);
    requirePerm(ctx, 'tables.update', sess.outletId ?? undefined);
    const to = await this.repo.require(ctx, 'table', toTableId);
    if (to.outletId !== sess.outletId) throw validation('Tables are in different outlets');
    if (to.data.status !== 'free') throw conflict('Target table is not free');
    const fromId = sess.data.tableIds[0];
    const from = await this.repo.require(ctx, 'table', fromId);
    const tx = this.repo.tx(ctx);
    tx.update(
      sess,
      { tableId: toTableId, tableIds: [toTableId, ...sess.data.tableIds.slice(1)] },
      { audit: 'table.transfer' },
    );
    tx.update(from, { status: 'free', sessionId: null });
    tx.update(to, { status: 'occupied', sessionId: sess.id });
    for (const mergedId of sess.data.tableIds.slice(1)) {
      const m = await this.repo.get(ctx, 'table', mergedId);
      if (m) tx.update(m, { mergedInto: toTableId });
    }
    tx.raw({
      sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'session-open-table' AND key = ?",
      params: [ctx.tenantId, fromId],
    });
    tx.raw({
      sql: "INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, 'session-open-table', ?, ?)",
      params: [ctx.tenantId, toTableId, sess.id],
    });
    await tx.commit();
  }

  /** Merge session B into A: B's orders move to A, B's tables join A's table group. */
  async merge(ctx, intoSessionId, fromSessionId) {
    if (intoSessionId === fromSessionId) throw validation('Cannot merge a session into itself');
    const a = await this.repo.require(ctx, 'table_session', intoSessionId);
    const b = await this.repo.require(ctx, 'table_session', fromSessionId);
    requirePerm(ctx, 'tables.update', a.outletId ?? undefined);
    if (a.outletId !== b.outletId) throw validation('Sessions are in different outlets');
    if (a.data.status !== 'open' || b.data.status !== 'open') throw conflict('Both sessions must be open');
    const tx = this.repo.tx(ctx);
    tx.update(
      a,
      (d) => ({
        ...d,
        tableIds: [...d.tableIds, ...b.data.tableIds],
        orderIds: [...d.orderIds, ...b.data.orderIds],
        guests: d.guests + b.data.guests,
      }),
      { audit: 'table.merge' },
    );
    tx.update(b, { status: 'merged', mergedInto: a.id });
    for (const tid of b.data.tableIds) {
      const t = await this.repo.require(ctx, 'table', tid);
      tx.update(t, { sessionId: a.id, mergedInto: a.data.tableIds[0] });
    }
    for (const oid of b.data.orderIds) {
      const o = await this.repo.require(ctx, 'order', oid);
      tx.update(o, { tableSessionId: a.id }, { audit: 'order.table.merge' });
    }
    await tx.commit();
  }
}
