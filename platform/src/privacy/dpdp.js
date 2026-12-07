import { conflict, validation } from '../kernel/errors.js';
import { newId, toIso } from '../kernel/util.js';
import { systemCtx } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';

const DAY = 86_400_000;
export const DSR_TYPES = ['access', 'correction', 'deletion', 'consent_withdrawal', 'grievance'];
/** Statutory response window for data principal requests; configurable per tenant. */
export const DSR_DEADLINE_DAYS = 30;
/**
 * Retention periods in days. Tax records (invoices, credit notes, orders) and the audit log are kept for the
 * statutory period and are never purged here; only ephemeral and personal data is.
 */
export const RETENTION_DEFAULTS = {
  inactiveCustomerDays: 1095,
  notificationDays: 365,
  sessionDays: 90,
  webhookDeliveryDays: 30,
  idempotencyDays: 7,
  outboxDoneDays: 30,
};

/** DPDP-aligned workflows: access/export, correction, erasure, consent withdrawal, grievance and retention. */
export class Privacy {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ customers: import('../engage/customers.js').Customers, db: import('../kernel/db.js').Db, now?: () => number, retention?: typeof RETENTION_DEFAULTS }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    this.now = deps.now ?? Date.now;
    this.retention = { ...RETENTION_DEFAULTS, ...(deps.retention ?? {}) };
  }

  async #open(ctx, customerId, type, note = '') {
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'dsr_request',
      {
        customerId,
        type,
        status: 'in_progress',
        note: note.slice(0, 300),
        receivedAt: toIso(ctx.now()),
        dueAt: toIso(ctx.now() + DSR_DEADLINE_DAYS * DAY),
      },
      { id: newId('DSR'), audit: `dsr.${type}.open` },
    );
    await tx.commit();
    return e;
  }

  async #close(ctx, req, status, result = {}) {
    const fresh = await this.repo.require(ctx, 'dsr_request', req.id);
    const tx = this.repo.tx(ctx);
    tx.update(
      fresh,
      { status, completedAt: toIso(ctx.now()), ...result },
      { audit: `dsr.${fresh.data.type}.${status}` },
    );
    await tx.commit();
  }

  /** Access request: everything held about the person, machine readable. Identity must be verified by the caller first. */
  async export(ctx, customerId) {
    requirePerm(ctx, 'privacy.manage');
    const c = await this.repo.require(ctx, 'customer', customerId);
    if (c.data.status === 'erased') throw conflict('Data for this customer has been erased');
    const req = await this.#open(ctx, customerId, 'access');
    const profile = await this.d.customers.profile(ctx, customerId);
    const bundle = {
      generatedAt: toIso(ctx.now()),
      format: 'og-box-data-export/1',
      subject: { id: customerId },
      profile: {
        name: profile.name,
        phone: profile.phone,
        email: profile.email,
        birthday: profile.birthday,
        addresses: profile.addresses,
        preferences: profile.preferences,
        tier: profile.tier,
      },
      consents: { current: profile.consents, log: await this.d.customers.consentLog(ctx, customerId) },
      orders: (await this.repo.listAll(ctx, 'order', { where: { customerId } })).map((o) => ({
        number: o.data.number,
        at: o.createdAt,
        channel: o.data.channel,
        status: o.data.status,
        total: o.data.totals.payable,
        items: o.data.lines.filter((l) => l.state !== 'void').map((l) => ({ name: l.name, qty: l.qty })),
      })),
      loyalty: { points: profile.points, walletBalance: profile.walletBalance },
      reservations: (await this.repo.listAll(ctx, 'reservation', { where: { customerId } })).map((r) => ({
        date: r.data.date,
        partySize: r.data.partySize,
        status: r.data.status,
      })),
      feedback: (
        await this.repo.listAll(ctx, 'feedback_case', {
          where: { status: ['open', 'assigned', 'in_progress', 'resolved', 'closed'] },
        })
      )
        .filter((f) => f.data.customerId === customerId)
        .map((f) => ({ rating: f.data.rating, comment: f.data.comment, at: f.createdAt })),
      communications: profile.communications,
    };
    await this.#close(ctx, req, 'completed', { records: bundle.orders.length });
    return bundle;
  }

  /** Correction request for contact details and preferences. */
  async correct(ctx, customerId, patch) {
    requirePerm(ctx, 'privacy.manage');
    const c = await this.repo.require(ctx, 'customer', customerId);
    if (c.data.status === 'erased') throw conflict('Data for this customer has been erased');
    const req = await this.#open(ctx, customerId, 'correction', Object.keys(patch).join(','));
    const phone = await this.d.customers.vault.decrypt(c.data.phoneEnc);
    await this.d.customers.upsert(ctx, {
      name: patch.name ?? c.data.name,
      phone: patch.phone ?? phone,
      email: patch.email,
      birthday: patch.birthday,
    });
    await this.#close(ctx, req, 'completed');
  }

  /** Withdraw consent for a channel/purpose; transactional messages for open orders can continue only if not withdrawn. */
  async withdrawConsent(ctx, customerId, { channel, purpose }) {
    requirePerm(ctx, 'privacy.manage');
    const req = await this.#open(ctx, customerId, 'consent_withdrawal', `${channel}:${purpose}`);
    await this.d.customers.recordConsent(ctx, customerId, { channel, purpose, granted: false, source: 'dsr' });
    await this.#close(ctx, req, 'completed');
  }

  /** Grievance intake for the Data Protection / Grievance Officer. */
  async grievance(ctx, customerId, text) {
    if (!text || text.length < 5) throw validation('Describe the grievance');
    return this.#open(ctx, customerId, 'grievance', text);
  }

  /**
   * Erasure: personal data is removed from the customer record, free-text feedback and notification metadata. Tax records
   * (orders, invoices) and the append-only consent/audit logs stay for the statutory period but no longer identify the
   * person: they reference an id that resolves to an empty profile.
   */
  async erase(ctx, customerId, { legalHold = false } = /** @type {any} */ ({})) {
    requirePerm(ctx, 'privacy.manage');
    const c = await this.repo.require(ctx, 'customer', customerId);
    if (c.data.status === 'erased') return { alreadyErased: true };
    if (legalHold) throw conflict('Erasure is blocked by a legal hold');
    const req = await this.#open(ctx, customerId, 'deletion');
    const tx = this.repo.tx(ctx);
    tx.update(
      c,
      {
        name: 'Erased customer',
        phoneEnc: null,
        phoneHash: null,
        phoneLast4: null,
        emailEnc: null,
        emailHash: null,
        birthday: null,
        prefs: {},
        addresses: [],
        referralCode: null,
        consents: {},
        status: 'erased',
        erasedAt: toIso(ctx.now()),
      },
      { audit: 'customer.erase' },
    );
    tx.raw({
      sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'customer-phone' AND ref = ?",
      params: [ctx.tenantId, customerId],
    });
    for (const n of await this.repo.listAll(ctx, 'notification', { where: { customerId } }))
      tx.update(n, { phoneLast4: null, params: [] });
    for (const f of await this.repo.listAll(ctx, 'feedback_case', {
      where: { status: ['open', 'assigned', 'in_progress', 'resolved', 'closed'] },
    }))
      if (f.data.customerId === customerId) tx.update(f, { comment: '[erased]' });
    for (const o of await this.repo.listAll(ctx, 'order', { where: { customerId } }))
      if (o.data.dest?.addressEnc) tx.update(o, { dest: { ...o.data.dest, addressEnc: null } });
    await tx.commit();
    await this.#close(ctx, req, 'completed');
    return { erased: true };
  }

  async overdue(ctx) {
    requirePerm(ctx, 'privacy.manage');
    return (await this.repo.listAll(ctx, 'dsr_request', { where: { status: 'in_progress' } }))
      .filter((r) => Date.parse(r.data.dueAt) < ctx.now())
      .map((r) => r.id);
  }

  /**
   * Retention job: anonymises customers inactive past the retention period and deletes ephemeral rows. Runs under a
   * tenant-scoped system context so it can never reach another tenant's data.
   */
  async runRetention(tenantId) {
    const ctx = systemCtx(tenantId, this.now);
    const r = this.retention;
    const out = { customersErased: 0, ephemeralDeleted: 0 };
    for (const c of await this.repo.listAll(ctx, 'customer', {})) {
      if (c.data.status === 'erased') continue;
      const last = Date.parse(c.data.stats.lastOrderAt ?? c.createdAt);
      if (ctx.now() - last > r.inactiveCustomerDays * DAY) {
        await this.erase(ctx, c.id);
        out.customersErased++;
      }
    }
    const del = async (sql, params) => (await this.d.db.run(sql, params)).changes;
    out.ephemeralDeleted += await del('DELETE FROM idempotency_keys WHERE tenant_id = ? AND created_at < ?', [
      tenantId,
      toIso(ctx.now() - r.idempotencyDays * DAY),
    ]);
    out.ephemeralDeleted += await del("DELETE FROM outbox WHERE tenant_id = ? AND status = 'done' AND created_at < ?", [
      tenantId,
      toIso(ctx.now() - r.outboxDoneDays * DAY),
    ]);
    out.ephemeralDeleted += await del(
      "DELETE FROM entities WHERE tenant_id = ? AND kind IN ('session') AND updated_at < ?",
      [tenantId, toIso(ctx.now() - r.sessionDays * DAY)],
    );
    out.ephemeralDeleted += await del(
      "DELETE FROM entities WHERE tenant_id = ? AND kind = 'webhook_delivery' AND updated_at < ?",
      [tenantId, toIso(ctx.now() - r.webhookDeliveryDays * DAY)],
    );
    out.ephemeralDeleted += await del(
      "DELETE FROM entities WHERE tenant_id = ? AND kind = 'notification' AND created_at < ?",
      [tenantId, toIso(ctx.now() - r.notificationDays * DAY)],
    );
    return out;
  }
}
