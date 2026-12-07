import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { systemCtx } from '../kernel/events.js';
import { divRound, percentOf } from '../kernel/money.js';
import { requirePerm } from '../iam/rbac.js';
import { computeLine, totals } from '../tax/gst.js';
import { localToMs, toIcs } from './reservations.js';

export const EVENT_DEFAULTS = {
  slotMin: 30,
  depositBps: 3000,
  holdMin: 60,
  termsVersion: '2026-12',
  cancellation: [
    { beforeDays: 14, refundBps: 10_000 },
    { beforeDays: 7, refundBps: 5_000 },
  ],
  venueCapacity: 100,
  openMin: 10 * 60,
  closeMin: 24 * 60,
};

const packageSchema = s.obj({
  name: s.str({ min: 1, max: 80 }),
  basePrice: s.int({ min: 0, max: 100_000_000 }),
  perGuestPrice: s.int({ min: 0, max: 10_000_000 }),
  minGuests: s.int({ min: 1, max: 500 }),
  maxGuests: s.int({ min: 1, max: 500 }),
  durationMin: s.int({ min: 60, max: 720 }),
  rateBps: s.int({ min: 0, max: 2800 }),
  addOns: s.opt(
    s.arr(
      s.obj({
        id: s.str({ max: 20, re: /^[a-z0-9-]+$/ }),
        name: s.str({ max: 60 }),
        price: s.int({ min: 0, max: 10_000_000 }),
        perGuest: s.opt(s.bool()),
      }),
      { max: 20 },
    ),
  ),
});
const requestSchema = s.obj({
  packageId: s.str({ max: 40 }),
  name: s.str({ min: 1, max: 80 }),
  phone: s.str({ min: 8, max: 20 }),
  date: s.str({ re: /^\d{4}-\d{2}-\d{2}$/ }),
  startMin: s.int({ min: 0, max: 1439 }),
  guests: s.int({ min: 1, max: 500 }),
  addOns: s.opt(s.arr(s.str({ max: 20 }), { max: 20 })),
  notes: s.opt(s.str({ max: 300 })),
});

/** Party and event packages: quotation, approval, terms, deposit, venue conflict prevention, cancellation refunds. */
export class Events {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ customers: import('../engage/customers.js').Customers, payments: import('../pay/payments.js').Payments }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    deps.payments.registerPurpose('event_deposit', {
      onSucceeded: async (ctx, payment, tx) => {
        const b = await this.repo.require(ctx, 'event_booking', payment.data.refId);
        const next = tx.update(
          b,
          { depositPaymentId: payment.id, depositPaid: payment.data.amount },
          { audit: 'event.deposit_paid' },
        );
        this.#maybeConfirm(tx, ctx, next);
      },
    });
  }

  async savePackage(ctx, input) {
    requirePerm(ctx, 'events.manage');
    const d = parse(packageSchema, input);
    if (d.maxGuests < d.minGuests) throw validation('maxGuests is below minGuests');
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'event_package',
      { ...d, addOns: d.addOns ?? [], status: 'active' },
      { id: newId('PKG'), audit: 'event.package.create' },
    );
    await tx.commit();
    return e;
  }

  async #policy(ctx, outletId) {
    const o = await this.repo.require(ctx, 'outlet', outletId);
    return { outlet: o, p: { ...EVENT_DEFAULTS, ...(o.data.policy?.events ?? {}) } };
  }

  /** Price a booking: package + guests + add-ons with GST (exclusive pricing, rate from the package). */
  static quote(pkg, guests, addOnIds, intraState = true) {
    const lines = [
      computeLine(
        { unitPrice: pkg.basePrice, qty: 1, rateBps: pkg.rateBps, inclusive: false, hsn: '9963', name: pkg.name },
        { intraState },
      ),
    ];
    if (pkg.perGuestPrice)
      lines.push(
        computeLine(
          {
            unitPrice: pkg.perGuestPrice,
            qty: guests,
            rateBps: pkg.rateBps,
            inclusive: false,
            hsn: '9963',
            name: `${pkg.name} per guest`,
          },
          { intraState },
        ),
      );
    for (const id of addOnIds) {
      const a = pkg.addOns.find((x) => x.id === id);
      if (!a) throw validation(`Unknown add-on ${id}`);
      lines.push(
        computeLine(
          {
            unitPrice: a.price,
            qty: a.perGuest ? guests : 1,
            rateBps: pkg.rateBps,
            inclusive: false,
            hsn: '9963',
            name: a.name,
          },
          { intraState },
        ),
      );
    }
    return { lines, totals: totals(lines) };
  }

  /** Request an event. The venue is held for the slot (conflicts are prevented by unique slot keys) until approved or the hold lapses. */
  async request(ctx, outletId, input) {
    requirePerm(ctx, 'orders.create', outletId);
    const d = parse(requestSchema, input);
    const pkg = await this.repo.require(ctx, 'event_package', d.packageId);
    const { outlet, p } = await this.#policy(ctx, outletId);
    if (d.guests < pkg.data.minGuests || d.guests > pkg.data.maxGuests)
      throw validation(`This package takes ${pkg.data.minGuests}-${pkg.data.maxGuests} guests`);
    if (d.guests > p.venueCapacity) throw validation('Guest count exceeds the venue capacity');
    if (d.startMin < p.openMin || d.startMin + pkg.data.durationMin > p.closeMin)
      throw validation('Outside event hours');
    const startMs = localToMs(d.date, d.startMin, outlet.data.utcOffsetMin);
    if (startMs < ctx.now()) throw validation('Events must be booked in the future');
    const quote = Events.quote(pkg.data, d.guests, d.addOns ?? []);
    const slots = [];
    for (let m = Math.floor(d.startMin / p.slotMin) * p.slotMin; m < d.startMin + pkg.data.durationMin; m += p.slotMin)
      slots.push(m / p.slotMin);
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const cust = await this.d.customers.upsert(sys, { name: d.name, phone: d.phone });
    const deposit = percentOf(quote.totals.payable, p.depositBps);
    const tx = this.repo.tx(ctx);
    const b = tx.insert(
      'event_booking',
      {
        packageId: pkg.id,
        packageName: pkg.data.name,
        customerId: cust.id,
        name: d.name,
        date: d.date,
        startMin: d.startMin,
        durationMin: pkg.data.durationMin,
        guests: d.guests,
        addOns: d.addOns ?? [],
        notes: sanitizeText(d.notes ?? '', 300),
        quote,
        depositDue: deposit,
        depositPaid: 0,
        depositPaymentId: null,
        approved: false,
        terms: null,
        slots,
        status: 'requested',
        holdUntil: new Date(ctx.now() + p.holdMin * 60_000).toISOString(),
        requestedBy: ctx.actor.id,
      },
      { id: newId('EVT'), outletId, audit: 'event.request' },
    );
    for (const sl of slots)
      tx.raw({
        sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
        params: [ctx.tenantId, 'venue-slot', `${outletId}:${d.date}:${sl}`, b.id],
      });
    try {
      await tx.commit();
    } catch (e) {
      if (e.code === 'conflict' && e.details?.reason === 'duplicate')
        throw conflict('The venue is already booked at that time', { reason: 'venue_conflict' });
      throw e;
    }
    return b;
  }

  /** Manager approval of a quotation; extends the hold so the customer can accept terms and pay the deposit. */
  async approve(ctx, id, { holdHours = 48 } = /** @type {any} */ ({})) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    requirePerm(ctx, 'events.approve', b.outletId ?? undefined);
    if (b.data.status !== 'requested') throw conflict(`Booking is ${b.data.status}`);
    const tx = this.repo.tx(ctx);
    const next = tx.update(
      b,
      {
        approved: true,
        approvedBy: ctx.actor.id,
        holdUntil: new Date(ctx.now() + holdHours * 3_600_000).toISOString(),
      },
      { audit: 'event.approve' },
    );
    this.#maybeConfirm(tx, ctx, next);
    await tx.commit();
  }

  async reject(ctx, id, reason) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    requirePerm(ctx, 'events.approve', b.outletId ?? undefined);
    if (b.data.status !== 'requested') throw conflict(`Booking is ${b.data.status}`);
    const tx = this.repo.tx(ctx);
    tx.update(b, { status: 'rejected', rejectReason: sanitizeText(reason ?? '', 120) }, { audit: 'event.reject' });
    this.#releaseSlots(tx, ctx, b);
    await tx.commit();
  }

  /** The customer accepts the event terms; the accepted version and time are recorded. */
  async acceptTerms(ctx, id, version) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    const { p } = await this.#policy(ctx, /** @type {string} */ (b.outletId));
    if (ctx.actor.kind === 'customer' && b.data.customerId !== ctx.actor.id) throw forbidden('Not your booking');
    if (version !== p.termsVersion)
      throw validation('Please accept the current event terms', { termsVersion: p.termsVersion });
    if (b.data.status !== 'requested') throw conflict(`Booking is ${b.data.status}`);
    const tx = this.repo.tx(ctx);
    const next = tx.update(
      b,
      { terms: { version, at: new Date(ctx.now()).toISOString(), ip: ctx.ip ?? null } },
      { audit: 'event.terms' },
    );
    this.#maybeConfirm(tx, ctx, next);
    await tx.commit();
  }

  /** Confirmed once approved, terms accepted and the deposit paid. */
  #maybeConfirm(tx, ctx, b) {
    if (b.data.status === 'requested' && b.data.approved && b.data.terms && b.data.depositPaid >= b.data.depositDue) {
      tx.update(b, { status: 'confirmed', confirmedAt: new Date(ctx.now()).toISOString() }, { audit: 'event.confirm' });
      tx.event('reservation.confirmed', { bookingId: b.id, kind: 'event' }, b.outletId);
    }
  }

  #releaseSlots(tx, ctx, b) {
    for (const sl of b.data.slots)
      tx.raw({
        sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'venue-slot' AND key = ?",
        params: [ctx.tenantId, `${b.outletId}:${b.data.date}:${sl}`],
      });
  }

  async expireHolds(ctx, outletId) {
    requirePerm(ctx, 'events.manage', outletId);
    let n = 0;
    for (const b of await this.repo.listAll(ctx, 'event_booking', { outletId, where: { status: 'requested' } })) {
      if (Date.parse(b.data.holdUntil) > ctx.now()) continue;
      const tx = this.repo.tx(ctx);
      tx.update(b, { status: 'cancelled', cancelReason: 'Hold expired' }, { audit: 'event.hold_expired' });
      this.#releaseSlots(tx, ctx, b);
      await tx.commit();
      n++;
    }
    return n;
  }

  /** Cancel a booking. The deposit refund follows the days-before-event policy; staff cancellations refund in full. */
  async cancel(ctx, id, { reason, byStaff = false }) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    const outletId = /** @type {string} */ (b.outletId);
    requirePerm(ctx, byStaff ? 'events.manage' : 'orders.create', outletId);
    if (!['requested', 'confirmed'].includes(b.data.status)) throw conflict(`Booking is ${b.data.status}`);
    if (!byStaff && ctx.actor.kind === 'customer' && b.data.customerId !== ctx.actor.id)
      throw forbidden('Not your booking');
    const { outlet, p } = await this.#policy(ctx, outletId);
    const days = (localToMs(b.data.date, b.data.startMin, outlet.data.utcOffsetMin) - ctx.now()) / 86_400_000;
    const rule = [...p.cancellation].sort((a, c) => c.beforeDays - a.beforeDays).find((c) => days >= c.beforeDays);
    const bps = byStaff ? 10_000 : (rule?.refundBps ?? 0);
    const refund = b.data.depositPaymentId ? divRound(b.data.depositPaid * bps, 10_000) : 0;
    const tx = this.repo.tx(ctx);
    tx.update(
      b,
      {
        status: 'cancelled',
        cancelReason: sanitizeText(reason ?? '', 120),
        refundBps: b.data.depositPaymentId ? bps : null,
        cancelledAt: new Date(ctx.now()).toISOString(),
      },
      { audit: 'event.cancel' },
    );
    this.#releaseSlots(tx, ctx, b);
    await tx.commit();
    if (refund > 0)
      await this.d.payments.refundByPolicy(
        ctx,
        b.data.depositPaymentId,
        refund,
        `Event cancelled (${bps / 100}% refund per policy)`,
      );
    return { refund, refundBps: b.data.depositPaymentId ? bps : 0 };
  }

  async complete(ctx, id) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    requirePerm(ctx, 'events.manage', b.outletId ?? undefined);
    if (b.data.status !== 'confirmed') throw conflict(`Booking is ${b.data.status}`);
    const tx = this.repo.tx(ctx);
    tx.update(
      b,
      { status: 'completed', balanceDue: b.data.quote.totals.payable - b.data.depositPaid },
      { audit: 'event.complete' },
    );
    await tx.commit();
  }

  async ics(ctx, id) {
    const b = await this.repo.require(ctx, 'event_booking', id);
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (b.outletId));
    const startMs = localToMs(b.data.date, b.data.startMin, outlet.data.utcOffsetMin);
    return toIcs({
      uid: `${b.id}@ogbox`,
      summary: `${b.data.packageName} at ${outlet.data.name}`,
      description: `${b.data.guests} guests.`,
      location: `${outlet.data.name}, ${outlet.data.tax.address}`,
      startMs,
      endMs: startMs + b.data.durationMin * 60_000,
      nowMs: ctx.now(),
    });
  }
}
