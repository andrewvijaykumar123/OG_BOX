import { conflict, forbidden, validation } from '../kernel/errors.js';
import { newId } from '../kernel/util.js';
import { APPROVAL_PERMS, can, requireMfa, requirePerm } from '../iam/rbac.js';

/**
 * Maker-checker approvals for consequential actions (discount, complimentary item, void, refund).
 * The requester can never approve their own request. Executors stage the approved change into the same
 * transaction that records the decision, so approval and effect are atomic and audited.
 */
export class Approvals {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
    /** @type {Map<string, (ctx: any, approval: any, tx: any) => Promise<void>>} */
    this.executors = new Map();
  }

  register(type, fn) {
    this.executors.set(type, fn);
  }

  /** True when the actor may perform `type` without a second person. */
  selfApprove(ctx, type, outletId) {
    return can(ctx, APPROVAL_PERMS[type], outletId);
  }

  async request(ctx, outletId, { type, orderId, amount = 0, reason, payload }) {
    if (!APPROVAL_PERMS[type]) throw validation('Unknown approval type');
    if (!reason || reason.length < 3) throw validation('A reason is required');
    requirePerm(
      ctx,
      `${type === 'comp' ? 'discount' : type}.${type === 'discount' || type === 'comp' ? 'apply' : 'request'}`,
      outletId,
    );
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'approval',
      { type, orderId, amount, reason, payload, status: 'pending', requestedBy: ctx.actor.id },
      { id: newId('APR'), outletId, audit: `approval.request.${type}` },
    );
    await tx.commit();
    return e;
  }

  async decide(ctx, id, { approve, note = '' }) {
    const a = await this.repo.require(ctx, 'approval', id);
    requirePerm(ctx, APPROVAL_PERMS[a.data.type], a.outletId ?? undefined);
    requireMfa(ctx, undefined, APPROVAL_PERMS[a.data.type]);
    if (a.data.status !== 'pending') throw conflict('Approval already decided');
    if (a.data.requestedBy === ctx.actor.id) throw forbidden('Requester cannot approve their own request');
    const tx = this.repo.tx(ctx);
    tx.update(
      a,
      {
        status: approve ? 'approved' : 'rejected',
        decidedBy: ctx.actor.id,
        decidedAt: new Date(ctx.now()).toISOString(),
        note,
      },
      { audit: `approval.${approve ? 'approve' : 'reject'}.${a.data.type}` },
    );
    if (approve) {
      const exec = this.executors.get(a.data.type);
      if (!exec) throw new Error(`No executor registered for ${a.data.type}`);
      await exec(ctx, a, tx);
    }
    await tx.commit();
    return a.data.type;
  }
}
