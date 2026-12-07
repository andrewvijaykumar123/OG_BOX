import { conflict, validation } from '../kernel/errors.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';

const CATEGORIES = ['food', 'service', 'delivery', 'ambience', 'price', 'other'];
const SLA_MS = 24 * 3_600_000;
const feedbackSchema = s.obj({
  orderId: s.str({ max: 40 }),
  rating: s.int({ min: 1, max: 5 }),
  category: s.enum(CATEGORIES),
  comment: s.opt(s.str({ max: 500 })),
});

/** Feedback intake, service-recovery cases (assign, resolve, SLA) and the reputation workflow. */
export class Feedback {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('./notifications.js').Notifications} notifications @param {{ reviewTemplate?: string }} [cfg] */
  constructor(repo, notifications, cfg = /** @type {any} */ ({})) {
    this.repo = repo;
    this.notifications = notifications;
    this.cfg = cfg;
  }

  /** Ratings of 3 or less open a recovery case; 4-5 closes it and may trigger a public-review request. */
  async submit(ctx, input) {
    const d = parse(feedbackSchema, input);
    const order = await this.repo.require(ctx, 'order', d.orderId);
    if (order.data.status !== 'completed') throw conflict('Feedback is accepted after the order is completed');
    if (ctx.actor.kind === 'customer' && order.data.customerId !== ctx.actor.id) throw validation('Not your order');
    const low = d.rating <= 3;
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'feedback_case',
      {
        orderId: d.orderId,
        customerId: order.data.customerId,
        rating: d.rating,
        category: d.category,
        comment: d.comment ?? '',
        status: low ? 'open' : 'closed',
        assigneeId: null,
        dueAt: new Date(ctx.now() + SLA_MS).toISOString(),
        history: [{ at: new Date(ctx.now()).toISOString(), by: ctx.actor.id, action: 'submitted' }],
      },
      { id: newId('FBK'), outletId: order.outletId, unique: [['feedback-order', d.orderId]], audit: 'feedback.submit' },
    );
    await tx.commit();
    if (!low && order.data.customerId && this.cfg.reviewTemplate)
      await this.notifications.send(ctx, {
        customerId: order.data.customerId,
        template: this.cfg.reviewTemplate,
        params: [order.data.number],
        orderId: order.id,
      });
    return e;
  }

  async #case(ctx, id, perm = 'feedback.manage') {
    const c = await this.repo.require(ctx, 'feedback_case', id);
    requirePerm(ctx, perm, c.outletId ?? undefined);
    return c;
  }

  async assign(ctx, id, assigneeId) {
    const c = await this.#case(ctx, id);
    if (['resolved', 'closed'].includes(c.data.status)) throw conflict('Case is already closed');
    const tx = this.repo.tx(ctx);
    tx.update(
      c,
      (d) => ({
        ...d,
        assigneeId,
        status: 'assigned',
        history: [
          ...d.history,
          { at: new Date(ctx.now()).toISOString(), by: ctx.actor.id, action: 'assigned', to: assigneeId },
        ],
      }),
      { audit: 'feedback.assign' },
    );
    await tx.commit();
  }

  async resolve(ctx, id, { resolution, compensationCoupon }) {
    const c = await this.#case(ctx, id);
    if (!resolution || resolution.length < 5) throw validation('A resolution note is required');
    if (!['open', 'assigned', 'in_progress'].includes(c.data.status)) throw conflict('Case is not open');
    const tx = this.repo.tx(ctx);
    tx.update(
      c,
      (d) => ({
        ...d,
        status: 'resolved',
        resolution,
        compensationCoupon: compensationCoupon ?? null,
        resolvedAt: new Date(ctx.now()).toISOString(),
        history: [...d.history, { at: new Date(ctx.now()).toISOString(), by: ctx.actor.id, action: 'resolved' }],
      }),
      { audit: 'feedback.resolve' },
    );
    await tx.commit();
  }

  async overdue(ctx, outletId) {
    requirePerm(ctx, 'feedback.manage', outletId);
    return (await this.repo.listAll(ctx, 'feedback_case', { outletId }))
      .filter(
        (c) => ['open', 'assigned', 'in_progress'].includes(c.data.status) && Date.parse(c.data.dueAt) < ctx.now(),
      )
      .map((c) => c.id);
  }

  /** Reputation summary: average rating (x100), promoters/detractors, open cases and resolution time. */
  async reputation(ctx, outletId) {
    requirePerm(ctx, 'reports.read', outletId);
    const all = await this.repo.listAll(ctx, 'feedback_case', { outletId });
    const n = all.length;
    const sum = all.reduce((a, c) => a + c.data.rating, 0);
    const promoters = all.filter((c) => c.data.rating >= 5).length;
    const detractors = all.filter((c) => c.data.rating <= 3).length;
    const resolved = all.filter((c) => c.data.resolvedAt);
    return {
      count: n,
      avgRatingX100: n ? Math.round((sum * 100) / n) : 0,
      npsLike: n ? Math.round(((promoters - detractors) * 100) / n) : 0,
      openCases: all.filter((c) => ['open', 'assigned', 'in_progress'].includes(c.data.status)).length,
      avgResolutionMs: resolved.length
        ? Math.round(
            resolved.reduce((a, c) => a + (Date.parse(c.data.resolvedAt) - Date.parse(c.createdAt)), 0) /
              resolved.length,
          )
        : 0,
      byCategory: Object.fromEntries(
        CATEGORIES.map((k) => [k, all.filter((c) => c.data.category === k && c.data.rating <= 3).length]),
      ),
    };
  }
}
