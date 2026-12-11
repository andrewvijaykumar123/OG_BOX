import { notFound, validation } from '../kernel/errors.js';
import { toIso } from '../kernel/util.js';
import { percentOf } from '../kernel/money.js';
import { sanitizeText } from '../kernel/validate.js';
import { PLANS } from './plans.js';
import { effectiveEntitlements } from './control.js';

const GST_BPS = 1800;
const DUE_DAYS = 15;
const RESTRICT_AFTER_DAYS = 14;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

const view = (r) => ({
  id: r.id,
  tenantId: r.tenant_id,
  brand: r.brand,
  period: r.period,
  lines: JSON.parse(r.lines),
  subtotal: r.subtotal,
  tax: r.tax,
  total: r.total,
  status: r.status,
  issuedAt: r.issued_at,
  dueAt: r.due_at,
  paidAt: r.paid_at,
  reference: r.reference,
});

/** Usage-based invoicing from the monthly rollups, and dunning that restricts tenants that stop paying. */
export class PlatformBilling {
  /** @param {any} p platform */
  constructor(p) {
    this.p = p;
  }

  /** One invoice per tenant per month (idempotent): the plan fee plus a per-order charge above the monthly allowance. */
  async generate(period, actor = 'system') {
    if (!MONTH.test(period ?? '')) throw validation('Period must be YYYY-MM');
    const tenants = await this.p.db.all(
      `SELECT id, plan FROM tenants WHERE demo = 0 AND status IN ('active', 'past_due', 'restricted')`,
    );
    const issued = toIso(this.p.now());
    const due = toIso(this.p.now() + DUE_DAYS * 86_400_000);
    let created = 0;
    for (const t of tenants) {
      if (
        await this.p.db.first('SELECT 1 AS x FROM invoices_platform WHERE tenant_id = ? AND period = ?', [t.id, period])
      )
        continue;
      const plan = PLANS[t.plan] ?? PLANS.growth;
      const doc = await this.p.control.doc(t.id);
      const limit = effectiveEntitlements(t.plan, doc.overrides).limits.ordersPerMonth;
      const orders =
        (
          await this.p.db.first(
            'SELECT COALESCE(SUM(orders), 0) AS n FROM metrics_daily WHERE tenant_id = ? AND business_date BETWEEN ? AND ?',
            [t.id, `${period}-01`, `${period}-31`],
          )
        )?.n ?? 0;
      const lines = [{ desc: `${plan.name} plan, ${period}`, qty: 1, unit: plan.priceMinor, amount: plan.priceMinor }];
      const extra = Math.max(0, orders - limit);
      if (extra > 0)
        lines.push({
          desc: `Orders above ${limit.toLocaleString('en-IN')} allowance`,
          qty: extra,
          unit: plan.overageMinor,
          amount: extra * plan.overageMinor,
        });
      const subtotal = lines.reduce((a, l) => a + l.amount, 0);
      const tax = percentOf(subtotal, GST_BPS);
      await this.p.db.run(
        'INSERT INTO invoices_platform (id, tenant_id, period, lines, subtotal, tax, total, status, issued_at, due_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        [
          `PINV-${period.replace('-', '')}-${t.id}`.slice(0, 60),
          t.id,
          period,
          JSON.stringify(lines),
          subtotal,
          tax,
          subtotal + tax,
          'issued',
          issued,
          due,
        ],
      );
      created++;
    }
    await this.p.tenants.audit('billing.generate', null, { period, created, actor });
    return { period, created };
  }

  async list({ status, tenantId, limit = 100 } = /** @type {any} */ ({})) {
    const where = [];
    const params = [];
    if (status) (where.push('i.status = ?'), params.push(status));
    if (tenantId) (where.push('i.tenant_id = ?'), params.push(tenantId));
    const rows = await this.p.db.all(
      `SELECT i.*, t.name AS brand FROM invoices_platform i LEFT JOIN tenants t ON t.id = i.tenant_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.issued_at DESC, i.id LIMIT ?`,
      [...params, Math.min(500, limit)],
    );
    return rows.map(view);
  }

  async get(id) {
    const r = await this.p.db.first(
      'SELECT i.*, t.name AS brand FROM invoices_platform i LEFT JOIN tenants t ON t.id = i.tenant_id WHERE i.id = ?',
      [id],
    );
    if (!r) throw notFound('Invoice');
    return view(r);
  }

  async markPaid(id, reference, actor) {
    const inv = await this.get(id);
    if (!['issued', 'overdue'].includes(inv.status)) throw validation(`A ${inv.status} invoice cannot be marked paid`);
    await this.p.db.run(`UPDATE invoices_platform SET status = 'paid', paid_at = ?, reference = ? WHERE id = ?`, [
      toIso(this.p.now()),
      sanitizeText(reference ?? '', 80),
      id,
    ]);
    await this.p.tenants.audit('billing.paid', inv.tenantId, { id, total: inv.total, actor });
    await this.#reinstate(inv.tenantId);
    return this.get(id);
  }

  async void(id, actor) {
    const inv = await this.get(id);
    if (!['issued', 'overdue'].includes(inv.status)) throw validation(`A ${inv.status} invoice cannot be voided`);
    await this.p.db.run(`UPDATE invoices_platform SET status = 'void' WHERE id = ?`, [id]);
    await this.p.tenants.audit('billing.void', inv.tenantId, { id, actor });
    await this.#reinstate(inv.tenantId);
    return this.get(id);
  }

  /** Back to active once nothing is overdue, but only for tenants that dunning itself moved. */
  async #reinstate(tenantId) {
    const t = await this.p.db.first('SELECT status, state_note FROM tenants WHERE id = ?', [tenantId]);
    if (!t || !['past_due', 'restricted'].includes(t.status) || t.state_note !== 'dunning') return;
    const open = await this.p.db.first(
      `SELECT 1 AS x FROM invoices_platform WHERE tenant_id = ? AND status IN ('issued', 'overdue') AND due_at < ?`,
      [tenantId, toIso(this.p.now())],
    );
    if (!open) await this.p.tenants.setState(tenantId, 'active', 'Payment received', 'system', 'billing');
  }

  /** Daily: flag overdue invoices, move tenants to past_due, then to restricted after two more weeks. */
  async dunning() {
    const now = toIso(this.p.now());
    await this.p.db.run(`UPDATE invoices_platform SET status = 'overdue' WHERE status = 'issued' AND due_at < ?`, [
      now,
    ]);
    const late = await this.p.db.all(
      `SELECT tenant_id, MIN(due_at) AS oldest FROM invoices_platform WHERE status = 'overdue' GROUP BY tenant_id`,
    );
    let moved = 0;
    for (const l of late) {
      const t = await this.p.db.first('SELECT status FROM tenants WHERE id = ?', [l.tenant_id]);
      const days = (this.p.now() - Date.parse(l.oldest)) / 86_400_000;
      try {
        if (t?.status === 'active') {
          await this.p.tenants.setState(l.tenant_id, 'past_due', 'Invoice overdue', 'system', 'dunning');
          moved++;
        } else if (t?.status === 'past_due' && days >= RESTRICT_AFTER_DAYS) {
          await this.p.tenants.setState(l.tenant_id, 'restricted', 'Invoice overdue 14+ days', 'system', 'dunning');
          moved++;
        }
      } catch {
        /* a tenant mid-change is picked up on the next run */
      }
    }
    return { overdue: late.length, moved };
  }

  async receivables() {
    const r = await this.p.db.first(
      `SELECT COALESCE(SUM(CASE WHEN status IN ('issued','overdue') THEN total END), 0) AS open,
              COALESCE(SUM(CASE WHEN status = 'overdue' THEN total END), 0) AS overdue,
              COALESCE(SUM(CASE WHEN status = 'paid' THEN total END), 0) AS paid FROM invoices_platform`,
    );
    return { open: r?.open ?? 0, overdue: r?.overdue ?? 0, paid: r?.paid ?? 0 };
  }
}
