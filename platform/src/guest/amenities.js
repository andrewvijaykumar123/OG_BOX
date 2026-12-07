import { conflict, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';

const PARKING_CAPACITY = 40;
const playSchema = s.obj({
  parent: s.str({ min: 1, max: 80 }),
  children: s.int({ min: 1, max: 6 }),
  minutes: s.opt(s.int({ min: 15, max: 240 })),
  note: s.opt(s.str({ max: 120 })),
});

/** Free guest services: parking tokens and kids' play-area sessions, each with a full audit trail. */
export class Amenities {
  /** @param {import('../kernel/repo.js').Repo} repo */
  constructor(repo) {
    this.repo = repo;
  }

  /** Issue a parking token (capacity-limited; one open token per plate). */
  async issueParking(ctx, outletId, { plate, name }) {
    requirePerm(ctx, 'tables.update', outletId);
    const p = String(plate ?? '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (p.length < 4 || p.length > 12) throw validation('Invalid vehicle number');
    const open = await this.repo.count(ctx, 'parking_token', { outletId, where: { status: 'issued' } });
    if (open >= PARKING_CAPACITY) throw conflict('Parking is full', { capacity: PARKING_CAPACITY });
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'parking_token',
      { plate: p, name: sanitizeText(name ?? '', 60), status: 'issued', issuedAt: new Date(ctx.now()).toISOString() },
      { id: newId('PK', 6), outletId, unique: [['parking-open-plate', `${outletId}:${p}`]], audit: 'parking.issue' },
    );
    await tx.commit();
    return e;
  }

  async returnParking(ctx, tokenId) {
    const t = await this.repo.require(ctx, 'parking_token', tokenId);
    requirePerm(ctx, 'tables.update', t.outletId ?? undefined);
    if (t.data.status !== 'issued') throw conflict('Token is already returned');
    const tx = this.repo.tx(ctx);
    tx.update(t, { status: 'returned', returnedAt: new Date(ctx.now()).toISOString() }, { audit: 'parking.return' });
    tx.raw({
      sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'parking-open-plate' AND key = ?",
      params: [ctx.tenantId, `${t.outletId}:${t.data.plate}`],
    });
    await tx.commit();
  }

  /** A parent requests play time; staff approve, start and end it. */
  async requestPlay(ctx, outletId, input) {
    requirePerm(ctx, 'orders.create', outletId);
    const d = parse(playSchema, input);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'play_session',
      {
        parent: d.parent,
        children: d.children,
        allowedMinutes: d.minutes ?? 60,
        note: sanitizeText(d.note ?? '', 120),
        status: 'requested',
        requestedAt: new Date(ctx.now()).toISOString(),
      },
      { id: newId('KD', 6), outletId, audit: 'play.request' },
    );
    await tx.commit();
    return e;
  }

  async #step(ctx, id, from, to, patch, audit) {
    const e = await this.repo.require(ctx, 'play_session', id);
    requirePerm(ctx, 'tables.update', e.outletId ?? undefined);
    if (!from.includes(e.data.status)) throw conflict(`Session is ${e.data.status}`);
    const tx = this.repo.tx(ctx);
    const next = tx.update(e, { status: to, ...patch }, { audit });
    await tx.commit();
    return next;
  }

  approvePlay(ctx, id) {
    return this.#step(ctx, id, ['requested'], 'approved', { approvedBy: ctx.actor.id }, 'play.approve');
  }

  declinePlay(ctx, id, reason) {
    return this.#step(
      ctx,
      id,
      ['requested'],
      'declined',
      { declineReason: sanitizeText(reason ?? '', 80) },
      'play.decline',
    );
  }

  startPlay(ctx, id) {
    return this.#step(ctx, id, ['approved'], 'playing', { startedAt: new Date(ctx.now()).toISOString() }, 'play.start');
  }

  async endPlay(ctx, id) {
    const e = await this.repo.require(ctx, 'play_session', id);
    const playedMs = e.data.startedAt ? ctx.now() - Date.parse(e.data.startedAt) : 0;
    return this.#step(
      ctx,
      id,
      ['playing'],
      'finished',
      {
        endedAt: new Date(ctx.now()).toISOString(),
        playedMs,
        overtimeMs: Math.max(0, playedMs - e.data.allowedMinutes * 60_000),
      },
      'play.end',
    );
  }

  /** Sessions still playing past their allowed time, with minutes over. */
  async overtime(ctx, outletId) {
    requirePerm(ctx, 'tables.read', outletId);
    return (await this.repo.listAll(ctx, 'play_session', { outletId, where: { status: 'playing' } }))
      .map((e) => ({
        id: e.id,
        parent: e.data.parent,
        overMin: Math.floor((ctx.now() - Date.parse(e.data.startedAt) - e.data.allowedMinutes * 60_000) / 60_000),
      }))
      .filter((x) => x.overMin >= 0);
  }
}
