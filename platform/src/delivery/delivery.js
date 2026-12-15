import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId, newOtp, newSecret, safeEqual } from '../kernel/util.js';
import { EVENTS, systemCtx } from '../kernel/events.js';
import { divRound } from '../kernel/money.js';
import { can, requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';

export const FAIL_REASONS = ['customer_unreachable', 'wrong_address', 'customer_refused', 'unsafe_location', 'other'];
export const DELIVERY_DEFAULTS = {
  staleGpsMs: 5 * 60_000,
  offerTtlMs: 90_000,
  slaMin: 45,
  prepMin: 15,
  speedKmh: 22,
  maxOtpAttempts: 5,
  riderBaseFee: 3000,
  riderPerKm: 800,
};
const OPEN = ['pending_assignment', 'assigned', 'accepted', 'picked_up', 'arrived'];

/** Great-circle distance in km between two E6 micro-degree points. */
export function distanceKm(aLat, aLng, bLat, bLng) {
  const rad = Math.PI / 180e6;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** ETA in whole minutes for a straight-line distance using a road factor of 1.35. */
export const etaMinutes = (km, speedKmh = DELIVERY_DEFAULTS.speedKmh) =>
  Math.max(1, Math.round(((km * 1.35) / speedKmh) * 60));

/**
 * Assignment strategies rank candidate riders (best first). Each receives `{ rider, km, stale }` rows and returns
 * the ordered rows. Register more with `Delivery.strategies`.
 */
export const STRATEGIES = {
  /** Closest rider wins. */
  nearest: (rows) => [...rows].sort((a, b) => a.km - b.km),
  /** Distance plus a penalty of 2 km per active delivery, so busy riders are used less. */
  balanced: (rows) =>
    [...rows].sort((a, b) => a.km + a.rider.data.activeCount * 2 - (b.km + b.rider.data.activeCount * 2)),
  /** Whoever has fewest active deliveries, distance as tie-break. */
  least_loaded: (rows) => [...rows].sort((a, b) => a.rider.data.activeCount - b.rider.data.activeCount || a.km - b.km),
};

const locSchema = s.arr(
  s.obj({
    latE6: s.int({ min: -90_000_000, max: 90_000_000 }),
    lngE6: s.int({ min: -180_000_000, max: 180_000_000 }),
    ts: s.int({ min: 0 }),
    acc: s.opt(s.int({ min: 0, max: 100_000 })),
  }),
  { min: 1, max: 100 },
);

/** Rider app + dispatch: assignment, GPS, ETA, tracking, OTP proof of delivery, COD and settlement. */
export class Delivery {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ orders: import('../ops/orders.js').Orders, payments: import('../pay/payments.js').Payments, vault: import('../privacy/vault.js').Vault, org: import('../org/org.js').Org, now?: () => number }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    /** @type {Record<string, (rows: any[]) => any[]>} */
    this.strategies = { ...STRATEGIES };
  }

  async #cfg(ctx, outletId) {
    return {
      ...DELIVERY_DEFAULTS,
      ...((await this.repo.require(ctx, 'outlet', outletId)).data.policy?.delivery ?? {}),
    };
  }

  /** Delivery fee, ETA and distance for a destination using continuous perKm tiers or outlet zones. */
  async quote(ctx, outletId, dest) {
    const outlet = await this.repo.require(ctx, 'outlet', outletId);
    const loc = outlet.data.location;
    if (!loc) throw conflict('Outlet location is not configured');
    const km = distanceKm(loc.latE6, loc.lngE6, dest.latE6, dest.lngE6);
    const cfg = await this.#cfg(ctx, outletId);
    const pk = outlet.data.perKm;
    if (pk && Array.isArray(pk.tiers) && pk.tiers.length) {
      const maxKm = pk.tiers[pk.tiers.length - 1].maxKm;
      if (km > maxKm) throw conflict('Address is outside the delivery area', { km: Math.round(km * 10) / 10 });
      let fee = 0,
        prev = Number(pk.freeKm ?? 0);
      for (const t of pk.tiers) {
        if (km > prev) fee += Math.round((Math.min(km, t.maxKm) - prev) * Number(t.perKmMinor ?? 0));
        prev = Math.max(prev, t.maxKm);
      }
      return { fee, etaMin: cfg.prepMin + etaMinutes(km, cfg.speedKmh), km10: Math.round(km * 10), zone: 'per-km' };
    }
    const zone = [...(outlet.data.zones ?? [])].sort((a, b) => a.maxKm - b.maxKm).find((z) => km <= z.maxKm);
    if (!zone) throw conflict('Address is outside the delivery area', { km: Math.round(km * 10) / 10 });
    return {
      fee: zone.feeMinor,
      etaMin: cfg.prepMin + etaMinutes(km, cfg.speedKmh),
      km10: Math.round(km * 10),
      zone: zone.name,
    };
  }

  /** Create the delivery record for a delivery order (on order creation), with a fresh proof-of-delivery OTP. */
  async onOrderCreated(ctx, e) {
    if (e.payload.channel !== 'deliver') return;
    const order = await this.repo.require(ctx, 'order', e.payload.orderId);
    if (!order.data.dest) return;
    const outletId = /** @type {string} */ (order.outletId);
    const cfg = await this.#cfg(ctx, outletId);
    const tx = this.repo.tx(ctx);
    tx.insert(
      'delivery',
      {
        orderId: order.id,
        status: 'pending_assignment',
        riderId: null,
        offeredTo: null,
        offerExpiresAt: null,
        rejectedBy: [],
        dest: order.data.dest,
        otpEnc: await this.d.vault.encrypt(newOtp(4)),
        otpAttempts: 0,
        trackToken: newSecret(12),
        distKm10: order.data.distKm10 ?? 0,
        etaMin: order.data.etaMin,
        slaDueAt: new Date(ctx.now() + cfg.slaMin * 60_000).toISOString(),
        businessDate: businessDate(ctx.now()),
        cod: order.data.codPending ?? false,
        timeline: [{ at: new Date(ctx.now()).toISOString(), s: 'pending_assignment' }],
      },
      { id: newId('DLV'), outletId, unique: [['delivery-order', order.id]], audit: 'delivery.create' },
    );
    try {
      await tx.commit();
    } catch (err) {
      if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
    }
  }

  async forOrder(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    return (
      (await this.repo.list(ctx, 'delivery', { outletId: order.outletId ?? undefined, where: { orderId }, limit: 1 }))
        .items[0] ?? null
    );
  }

  // ---- riders -----------------------------------------------------------------------------------

  async registerRider(ctx, outletId, { userId, name, vehicle = 'bike' }) {
    requirePerm(ctx, 'delivery.manage', outletId);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'rider',
      {
        userId,
        name: sanitizeText(name, 60),
        vehicle,
        status: 'offline',
        available: false,
        activeCount: 0,
        lastLoc: null,
        locStatus: 'unknown',
      },
      { id: `RDR-${userId}`, outletId, unique: [['rider-user', `${outletId}:${userId}`]], audit: 'rider.register' },
    );
    await tx.commit();
    return e;
  }

  async #me(ctx, outletId) {
    requirePerm(ctx, 'delivery.rider', outletId);
    const r = await this.repo.get(ctx, 'rider', `RDR-${ctx.actor.id}`);
    if (!r || r.outletId !== outletId) throw forbidden('Not a rider at this outlet');
    return r;
  }

  /** Go on/off duty. Going available needs location permission, otherwise only manual assignment can reach the rider. */
  async setAvailability(ctx, outletId, available, { locationPermission = 'granted' } = /** @type {any} */ ({})) {
    const r = await this.#me(ctx, outletId);
    if (!available && r.data.activeCount > 0) throw conflict('Finish your active deliveries before going off duty');
    const tx = this.repo.tx(ctx);
    tx.update(
      r,
      { available, status: available ? 'available' : 'offline', locStatus: locationPermission },
      { audit: available ? 'rider.online' : 'rider.offline' },
    );
    await tx.commit();
  }

  /**
   * GPS updates, possibly buffered while the device was offline: points can arrive late and out of order. Only the
   * newest point replaces the last known location; future-dated or older points are ignored.
   */
  async pushLocations(ctx, outletId, points) {
    const r = await this.#me(ctx, outletId);
    const list = parse(locSchema, points);
    const newest = list.filter((p) => p.ts <= ctx.now() + 120_000).sort((a, b) => b.ts - a.ts)[0];
    if (!newest || (r.data.lastLoc && newest.ts <= r.data.lastLoc.ts)) return { accepted: 0 };
    const tx = this.repo.tx(ctx);
    tx.update(r, { lastLoc: newest, locStatus: 'granted' });
    for (const d of await this.repo.listAll(ctx, 'delivery', {
      outletId,
      where: { riderId: `RDR-${ctx.actor.id}`, status: ['accepted', 'picked_up', 'arrived'] },
    })) {
      const km = distanceKm(newest.latE6, newest.lngE6, d.data.dest.latE6, d.data.dest.lngE6);
      tx.update(d, {
        etaMin: d.data.status === 'accepted' ? d.data.etaMin : etaMinutes(km),
        liveKm10: Math.round(km * 10),
      });
    }
    await tx.commit();
    return { accepted: list.length };
  }

  // ---- assignment -------------------------------------------------------------------------------

  /** Candidate riders: on duty, location permission granted, not already rejected. Stale GPS ranks as far away. */
  async #candidates(ctx, delivery, cfg) {
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (delivery.outletId));
    const origin = outlet.data.location ?? delivery.data.dest;
    const rows = [];
    for (const r of await this.repo.listAll(ctx, 'rider', {
      outletId: delivery.outletId ?? undefined,
      where: { available: true },
    })) {
      if (delivery.data.rejectedBy.includes(r.id) || r.data.locStatus === 'denied') continue;
      const loc = r.data.lastLoc;
      const stale = !loc || ctx.now() - loc.ts > cfg.staleGpsMs;
      const km = stale ? 999 : distanceKm(loc.latE6, loc.lngE6, origin.latE6, origin.lngE6);
      rows.push({ rider: r, km, stale });
    }
    return rows;
  }

  /** Offer the delivery to a rider (manual) or to the best one by strategy (auto). The rider must accept. */
  async assign(ctx, deliveryId, { riderId, strategy } = /** @type {any} */ ({})) {
    const d = await this.repo.require(ctx, 'delivery', deliveryId);
    const outletId = /** @type {string} */ (d.outletId);
    requirePerm(ctx, 'delivery.manage', outletId);
    if (!['pending_assignment', 'assigned'].includes(d.data.status)) throw conflict(`Delivery is ${d.data.status}`);
    const cfg = await this.#cfg(ctx, outletId);
    let chosen;
    if (riderId) {
      chosen = await this.repo.require(ctx, 'rider', riderId);
      if (chosen.outletId !== outletId) throw validation('Rider belongs to another outlet');
    } else {
      const policy = await this.d.org.policy(ctx, outletId);
      const rank = this.strategies[strategy ?? policy.deliveryStrategy ?? 'balanced'];
      if (!rank) throw validation('Unknown assignment strategy');
      const best = rank(await this.#candidates(ctx, d, cfg))[0];
      if (!best) throw conflict('No rider is available');
      chosen = best.rider;
    }
    const tx = this.repo.tx(ctx);
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'assigned',
        offeredTo: chosen.id,
        offerExpiresAt: new Date(ctx.now() + cfg.offerTtlMs).toISOString(),
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'assigned', riderId: chosen.id }],
      }),
      { audit: 'delivery.assign' },
    );
    tx.event(EVENTS.DELIVERY_ASSIGNED, { deliveryId, riderId: chosen.id, orderId: d.data.orderId }, outletId);
    await tx.commit();
    return chosen.id;
  }

  /** Offers that were not answered in time go to the next rider. */
  async expireOffers(ctx, outletId) {
    requirePerm(ctx, 'delivery.manage', outletId);
    let n = 0;
    for (const d of await this.repo.listAll(ctx, 'delivery', { outletId, where: { status: 'assigned' } })) {
      if (Date.parse(d.data.offerExpiresAt) > ctx.now()) continue;
      const tx = this.repo.tx(ctx);
      tx.update(
        d,
        (x) => ({ ...x, status: 'pending_assignment', rejectedBy: [...x.rejectedBy, x.offeredTo], offeredTo: null }),
        { audit: 'delivery.offer_expired' },
      );
      await tx.commit();
      try {
        await this.assign(ctx, d.id);
      } catch {
        /* no rider free: stays pending for the dispatcher */
      }
      n++;
    }
    return n;
  }

  async accept(ctx, deliveryId) {
    const { d, rider } = await this.#mine(ctx, deliveryId, ['assigned']);
    if (d.data.offeredTo !== rider.id) throw forbidden('This delivery was not offered to you');
    if (Date.parse(d.data.offerExpiresAt) < ctx.now()) throw conflict('The offer has expired');
    const tx = this.repo.tx(ctx);
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'accepted',
        riderId: rider.id,
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'accepted' }],
      }),
      { audit: 'delivery.accept' },
    );
    tx.update(rider, { activeCount: rider.data.activeCount + 1, status: 'busy' });
    await tx.commit();
  }

  async reject(ctx, deliveryId, reason = 'declined') {
    const { d, rider } = await this.#mine(ctx, deliveryId, ['assigned']);
    if (d.data.offeredTo !== rider.id) throw forbidden('This delivery was not offered to you');
    const tx = this.repo.tx(ctx);
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'pending_assignment',
        offeredTo: null,
        rejectedBy: [...x.rejectedBy, rider.id],
        timeline: [
          ...x.timeline,
          { at: new Date(ctx.now()).toISOString(), s: 'rejected', reason: sanitizeText(reason, 60) },
        ],
      }),
      { audit: 'delivery.reject' },
    );
    await tx.commit();
    try {
      await this.assign(systemCtx(ctx.tenantId, ctx.now), deliveryId);
    } catch {
      /* dispatcher takes over */
    }
  }

  /** Manager takes the delivery from one rider and offers it to another. */
  async reassign(ctx, deliveryId, { riderId, strategy } = /** @type {any} */ ({})) {
    const d = await this.repo.require(ctx, 'delivery', deliveryId);
    requirePerm(ctx, 'delivery.manage', d.outletId ?? undefined);
    if (!['assigned', 'accepted'].includes(d.data.status)) throw conflict('Only assigned deliveries can be reassigned');
    const tx = this.repo.tx(ctx);
    if (d.data.riderId) {
      const r = await this.repo.require(ctx, 'rider', d.data.riderId);
      tx.update(r, {
        activeCount: Math.max(0, r.data.activeCount - 1),
        status: r.data.activeCount <= 1 ? 'available' : r.data.status,
      });
    }
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'pending_assignment',
        riderId: null,
        rejectedBy: [...x.rejectedBy, x.riderId ?? x.offeredTo],
        offeredTo: null,
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'reassigned', by: ctx.actor.id }],
      }),
      { audit: 'delivery.reassign' },
    );
    await tx.commit();
    return this.assign(ctx, deliveryId, { riderId, strategy });
  }

  async #mine(ctx, deliveryId, statuses) {
    const d = await this.repo.require(ctx, 'delivery', deliveryId);
    const outletId = /** @type {string} */ (d.outletId);
    const rider = await this.#me(ctx, outletId);
    if (!statuses.includes(d.data.status)) throw conflict(`Delivery is ${d.data.status}`);
    if (d.data.riderId && d.data.riderId !== rider.id) throw forbidden('Not your delivery');
    return { d, rider, outletId };
  }

  /** Rider collected the food: the order goes out for delivery. */
  async pickUp(ctx, deliveryId) {
    const { d } = await this.#mine(ctx, deliveryId, ['accepted']);
    const order = await this.repo.require(ctx, 'order', d.data.orderId);
    if (order.data.status !== 'ready') throw conflict('The order is not ready for pickup yet');
    const sys = systemCtx(ctx.tenantId, ctx.now);
    await this.d.orders.transition(sys, order.id, 'out_for_delivery');
    const tx = this.repo.tx(ctx);
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'picked_up',
        pickedUpAt: new Date(ctx.now()).toISOString(),
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'picked_up' }],
      }),
      { audit: 'delivery.pickup' },
    );
    await tx.commit();
  }

  async arrived(ctx, deliveryId) {
    const { d } = await this.#mine(ctx, deliveryId, ['picked_up']);
    const tx = this.repo.tx(ctx);
    tx.update(d, (x) => ({
      ...x,
      status: 'arrived',
      timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'arrived' }],
    }));
    await tx.commit();
  }

  /** Turn-by-turn navigation link for the rider's own delivery (opens the maps app with the destination set). */
  async navigationLink(ctx, deliveryId) {
    const { d } = await this.#mine(ctx, deliveryId, ['accepted', 'picked_up', 'arrived']);
    const lat = (d.data.dest.latE6 / 1e6).toFixed(6);
    const lng = (d.data.dest.lngE6 / 1e6).toFixed(6);
    return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=two-wheeler`;
  }

  /** The OTP the customer sees in their order view (never shown to riders). */
  async otpFor(ctx, orderId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    if (
      ctx.actor.kind === 'customer'
        ? order.data.customerId !== ctx.actor.id
        : !can(ctx, 'delivery.manage', order.outletId ?? undefined)
    )
      throw forbidden('Not allowed');
    const d = await this.forOrder(ctx, orderId);
    return d ? this.d.vault.decrypt(d.data.otpEnc) : null;
  }

  /**
   * Complete delivery with the customer's OTP. Five wrong attempts lock the OTP; a manager can then override with
   * a recorded reason. COD is collected here and credited to the rider's ledger.
   */
  async deliver(ctx, deliveryId, { otp } = /** @type {any} */ ({})) {
    const { d, rider, outletId } = await this.#mine(ctx, deliveryId, ['picked_up', 'arrived']);
    const cfg = await this.#cfg(ctx, outletId);
    if (d.data.otpAttempts >= cfg.maxOtpAttempts) throw forbidden('OTP is locked; ask a manager to override');
    const good = typeof otp === 'string' && safeEqual(otp, await this.d.vault.decrypt(d.data.otpEnc));
    if (!good) {
      const tx = this.repo.tx(ctx);
      tx.update(d, { otpAttempts: d.data.otpAttempts + 1 }, { audit: 'delivery.otp_failed' });
      await tx.commit();
      throw validation('Incorrect OTP', { attemptsLeft: cfg.maxOtpAttempts - d.data.otpAttempts - 1 });
    }
    return this.#complete(ctx, d, rider, outletId, { type: 'otp' });
  }

  /** Manager override of proof of delivery when the OTP cannot be used (recorded with a reason). */
  async overrideDeliver(ctx, deliveryId, reason) {
    const d = await this.repo.require(ctx, 'delivery', deliveryId);
    requirePerm(ctx, 'delivery.manage', d.outletId ?? undefined);
    if (!reason || reason.length < 5) throw validation('A reason is required');
    if (!['picked_up', 'arrived'].includes(d.data.status)) throw conflict(`Delivery is ${d.data.status}`);
    const rider = await this.repo.require(ctx, 'rider', /** @type {string} */ (d.data.riderId));
    return this.#complete(ctx, d, rider, /** @type {string} */ (d.outletId), {
      type: 'manager_override',
      reason: sanitizeText(reason, 120),
      by: ctx.actor.id,
    });
  }

  async #complete(ctx, d, rider, outletId, proof) {
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const pay = (
      await this.repo.listAll(ctx, 'payment', { outletId, where: { orderId: d.data.orderId, status: 'cod_pending' } })
    )[0];
    if (pay)
      await this.d.payments.collectCod(
        ctx.actor.kind === 'user' && can(ctx, 'delivery.rider') ? ctx : sys,
        pay.id,
        rider.id,
      );
    await this.d.orders.transition(sys, d.data.orderId, 'completed');
    const cfg = await this.#cfg(ctx, outletId);
    const earning = cfg.riderBaseFee + divRound(cfg.riderPerKm * (d.data.distKm10 ?? 0), 10);
    const fresh = await this.repo.require(ctx, 'delivery', d.id);
    const riderNow = await this.repo.require(ctx, 'rider', rider.id);
    const tx = this.repo.tx(ctx);
    tx.update(
      fresh,
      (x) => ({
        ...x,
        status: 'delivered',
        deliveredAt: new Date(ctx.now()).toISOString(),
        proof: { ...proof, at: new Date(ctx.now()).toISOString() },
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'delivered' }],
        earning,
      }),
      { audit: 'delivery.delivered' },
    );
    tx.update(riderNow, {
      activeCount: Math.max(0, riderNow.data.activeCount - 1),
      status: riderNow.data.activeCount <= 1 ? 'available' : 'busy',
    });
    tx.ledger('rider_earnings', {
      outletId,
      subject: rider.id,
      amount: earning,
      ref: d.id,
      data: { orderId: d.data.orderId },
    });
    tx.event(EVENTS.ORDER_DELIVERED, { orderId: d.data.orderId, deliveryId: d.id }, outletId);
    await tx.commit();
    return { earning };
  }

  async fail(ctx, deliveryId, { reason, note = '' }) {
    if (!FAIL_REASONS.includes(reason)) throw validation('Unknown failure reason');
    const { d, rider, outletId } = await this.#mine(ctx, deliveryId, ['picked_up', 'arrived']);
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const order = await this.repo.require(ctx, 'order', d.data.orderId);
    await this.d.orders.cancel(sys, order.id, `Delivery failed: ${reason}`);
    const pay = (
      await this.repo.listAll(ctx, 'payment', { outletId, where: { orderId: order.id, status: 'cod_pending' } })
    )[0];
    const tx = this.repo.tx(ctx);
    if (pay) tx.update(pay, { status: 'cod_failed' });
    tx.update(
      d,
      (x) => ({
        ...x,
        status: 'failed',
        failReason: reason,
        failNote: sanitizeText(note, 200),
        refundRequired: order.data.paid > 0,
        timeline: [...x.timeline, { at: new Date(ctx.now()).toISOString(), s: 'failed', reason }],
      }),
      { audit: 'delivery.failed' },
    );
    const r = await this.repo.require(ctx, 'rider', rider.id);
    tx.update(r, {
      activeCount: Math.max(0, r.data.activeCount - 1),
      status: r.data.activeCount <= 1 ? 'available' : 'busy',
    });
    await tx.commit();
  }

  // ---- tracking ---------------------------------------------------------------------------------

  /**
   * What a customer (or an unauthenticated tracking link) may see. Rider location is shared only while the order is
   * on the road, rounded to ~10 m, and flagged stale when it has not updated recently. The OTP is shown only to the
   * order's own customer, never on the public link.
   */
  async trackingView(ctx, { orderId, trackToken }) {
    // Authorise first (customer, tracking token or dispatcher), then read with a tenant-scoped system context so a
    // public link works without any outlet scope.
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const order = await this.repo.require(sys, 'order', orderId);
    const d = await this.forOrder(sys, orderId);
    if (!d) throw conflict('This order is not a delivery');
    const owner = ctx.actor.kind === 'customer' && order.data.customerId === ctx.actor.id;
    if (
      !owner &&
      !(trackToken && safeEqual(trackToken, d.data.trackToken)) &&
      !can(ctx, 'delivery.manage', order.outletId ?? undefined)
    )
      throw forbidden('Not allowed');
    const onRoad = ['picked_up', 'arrived'].includes(d.data.status);
    const rider = onRoad && d.data.riderId ? await this.repo.get(sys, 'rider', d.data.riderId) : null;
    const loc = rider?.data.lastLoc;
    const cfg = await this.#cfg(sys, /** @type {string} */ (order.outletId));
    return {
      status: d.data.status,
      etaMin: d.data.etaMin,
      riderName: rider ? rider.data.name.split(' ')[0] : null,
      location: loc
        ? {
            lat: Math.round(loc.latE6 / 100) / 1e4,
            lng: Math.round(loc.lngE6 / 100) / 1e4,
            ageSec: Math.round((ctx.now() - loc.ts) / 1000),
            stale: ctx.now() - loc.ts > cfg.staleGpsMs,
          }
        : null,
      otp: owner && !['delivered', 'failed'].includes(d.data.status) ? await this.d.vault.decrypt(d.data.otpEnc) : null,
      timeline: d.data.timeline.map((t) => ({ at: t.at, s: t.s })),
    };
  }

  // ---- SLA, heatmap, settlement -----------------------------------------------------------------

  /** Open deliveries that are late or forecast to be late (ETA beyond the SLA deadline). */
  async slaAlerts(ctx, outletId) {
    requirePerm(ctx, 'delivery.manage', outletId);
    const out = [];
    for (const d of await this.repo.listAll(ctx, 'delivery', { outletId, where: { status: OPEN } })) {
      const due = Date.parse(d.data.slaDueAt);
      const forecast = ctx.now() + (d.data.etaMin ?? 0) * 60_000;
      if (ctx.now() > due)
        out.push({ deliveryId: d.id, kind: 'breached', lateMin: Math.round((ctx.now() - due) / 60_000) });
      else if (forecast > due)
        out.push({ deliveryId: d.id, kind: 'at_risk', lateMin: Math.round((forecast - due) / 60_000) });
    }
    return out;
  }

  /** Delivery density by grid cell (cell size in micro-degrees, default ~500 m) with average delivery time. */
  async heatmap(ctx, outletId, { from, to, cellE6 = 5000 }) {
    requirePerm(ctx, 'reports.read', outletId);
    const cells = new Map();
    for (const d of await this.repo.listAll(ctx, 'delivery', {
      outletId,
      where: { businessDate: { gte: from, lte: to } },
    })) {
      const key = `${Math.floor(d.data.dest.latE6 / cellE6) * cellE6}:${Math.floor(d.data.dest.lngE6 / cellE6) * cellE6}`;
      const c = cells.get(key) ?? {
        latE6: Math.floor(d.data.dest.latE6 / cellE6) * cellE6,
        lngE6: Math.floor(d.data.dest.lngE6 / cellE6) * cellE6,
        count: 0,
        failed: 0,
        totalMin: 0,
        delivered: 0,
      };
      c.count++;
      if (d.data.status === 'failed') c.failed++;
      if (d.data.deliveredAt) {
        c.delivered++;
        c.totalMin += (Date.parse(d.data.deliveredAt) - Date.parse(d.createdAt)) / 60_000;
      }
      cells.set(key, c);
    }
    return [...cells.values()]
      .map((c) => ({
        latE6: c.latE6,
        lngE6: c.lngE6,
        count: c.count,
        failed: c.failed,
        avgMinutes: c.delivered ? Math.round(c.totalMin / c.delivered) : null,
      }))
      .sort((a, b) => b.count - a.count);
  }

  /** What a rider owes (COD collected) and is owed (earnings), before settlement. */
  async riderBalance(ctx, riderId) {
    requirePerm(ctx, 'delivery.manage');
    return {
      codOutstanding: (await this.repo.ledgerBalance(ctx, 'cod', riderId)).amount,
      earningsOwed: (await this.repo.ledgerBalance(ctx, 'rider_earnings', riderId)).amount,
    };
  }

  /** Settle a rider: COD cash handed in against COD collected, and earnings paid out. Shortfalls are recorded. */
  async settleRider(ctx, outletId, riderId, { cashHandedOver, payout }) {
    requirePerm(ctx, 'settlements.manage', outletId);
    const bal = await this.riderBalance(systemCtx(ctx.tenantId, ctx.now), riderId);
    if (!Number.isInteger(cashHandedOver) || cashHandedOver < 0 || cashHandedOver > bal.codOutstanding)
      throw validation('Cash handed over must be between 0 and the COD outstanding');
    if (!Number.isInteger(payout) || payout < 0 || payout > bal.earningsOwed)
      throw validation('Payout cannot exceed earnings owed');
    const shortfall = bal.codOutstanding - cashHandedOver;
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'rider_settlement',
      {
        riderId,
        codExpected: bal.codOutstanding,
        cashHandedOver,
        shortfall,
        payout,
        status: shortfall ? 'shortfall' : 'settled',
        settledBy: ctx.actor.id,
      },
      { id: newId('RST'), outletId, audit: 'rider.settle' },
    );
    tx.ledger('cod', {
      outletId,
      subject: riderId,
      amount: -bal.codOutstanding,
      ref: e.id,
      data: { type: 'settlement', handedOver: cashHandedOver, shortfall },
    });
    if (payout)
      tx.ledger('rider_earnings', { outletId, subject: riderId, amount: -payout, ref: e.id, data: { type: 'payout' } });
    await tx.commit();
    return e;
  }
}
