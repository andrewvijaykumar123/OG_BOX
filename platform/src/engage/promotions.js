import { conflict, forbidden, validation } from '../kernel/errors.js';
import { divRound, percentOf } from '../kernel/money.js';
import { parse, s } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { businessDate } from '../tax/gst.js';

const hhmm = s.str({ re: /^\d{2}:\d{2}$/ });

/** The customer acted for must be the order's own customer; customer actors can only act as themselves. */
function assertOrderCustomer(ctx, order, customerId, required = false) {
  if (ctx.actor.kind === 'customer') {
    if (order.data.customerId !== ctx.actor.id || (customerId && customerId !== ctx.actor.id))
      throw forbidden('Not your order');
    return ctx.actor.id;
  }
  if (customerId && order.data.customerId !== customerId) throw validation('Order belongs to another customer');
  if (required && !customerId) throw validation('customerId is required');
  return customerId ?? null;
}
const couponSchema = s.obj({
  code: s.str({ min: 3, max: 20, re: /^[A-Z0-9]+$/ }),
  type: s.enum(['pct', 'amount', 'bogo', 'happy_hour']),
  value: s.opt(s.int({ min: 1, max: 100_000_000 })),
  maxDiscount: s.opt(s.int({ min: 1, max: 100_000_000 })),
  minOrder: s.opt(s.int({ min: 0, max: 100_000_000 })),
  validFrom: s.str({ re: /^\d{4}-\d{2}-\d{2}$/ }),
  validTo: s.str({ re: /^\d{4}-\d{2}-\d{2}$/ }),
  outlets: s.opt(s.arr(s.str({ max: 40 }), { max: 100 })),
  channels: s.opt(s.arr(s.enum(['dine', 'take', 'deliver', 'qr']), { max: 4 })),
  stackable: s.opt(s.bool()),
  auto: s.opt(s.bool()),
  maxRedemptions: s.opt(s.int({ min: 1, max: 10_000_000 })),
  perCustomer: s.opt(s.int({ min: 1, max: 1000 })),
  firstOrderOnly: s.opt(s.bool()),
  hours: s.opt(s.obj({ from: hhmm, to: hhmm })),
  days: s.opt(s.arr(s.int({ min: 0, max: 6 }), { max: 7 })),
  bogo: s.opt(
    s.obj({
      buyItemId: s.str({ max: 40 }),
      getItemId: s.opt(s.str({ max: 40 })),
      buyQty: s.int({ min: 1, max: 10 }),
      getQty: s.int({ min: 1, max: 10 }),
    }),
  ),
});

const toMin = (h) => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
const MAX_PER_CUSTOMER_PER_DAY = 3;

/** Coupons, BOGO and happy-hour rules with validity, outlet/channel limits, stacking and abuse prevention. */
export class Promotions {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../ops/orders.js').Orders} orders */
  constructor(repo, orders) {
    this.repo = repo;
    this.orders = orders;
  }

  async create(ctx, input) {
    requirePerm(ctx, 'promo.manage');
    const d = parse(couponSchema, input);
    if (d.type === 'bogo' ? !d.bogo : !d.value)
      throw validation(d.type === 'bogo' ? 'BOGO needs a bogo rule' : 'value is required');
    if ((d.type === 'pct' || d.type === 'happy_hour') && d.value > 10000)
      throw validation('Percentage cannot exceed 100%');
    if (d.type === 'happy_hour' && !d.hours) throw validation('Happy hour needs hours');
    if (d.validTo < d.validFrom) throw validation('validTo is before validFrom');
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'coupon',
      {
        ...d,
        outlets: d.outlets ?? ['*'],
        channels: d.channels ?? ['dine', 'take', 'deliver', 'qr'],
        stackable: d.stackable ?? false,
        status: 'active',
        used: 0,
      },
      { id: newId('CPN'), unique: [['coupon-code', d.code]], audit: 'coupon.create' },
    );
    await tx.commit();
    return e;
  }

  /** Discount (paise) this coupon gives on the order, or the reason it does not apply. */
  async evaluate(ctx, coupon, order, customer) {
    const c = coupon.data;
    const fail = (reason) => ({ ok: false, reason, amount: 0 });
    const now = ctx.now();
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (order.outletId));
    const date = businessDate(now, outlet.data.utcOffsetMin);
    if (c.status !== 'active') return fail('inactive');
    if (date < c.validFrom || date > c.validTo) return fail('expired');
    if (!c.outlets.includes('*') && !c.outlets.includes(/** @type {string} */ (order.outletId)))
      return fail('outlet_not_eligible');
    if (!c.channels.includes(order.data.channel)) return fail('channel_not_eligible');
    const local = new Date(now + outlet.data.utcOffsetMin * 60_000);
    if (c.days && !c.days.includes(local.getUTCDay())) return fail('day_not_eligible');
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
    if (c.hours && !(toMin(c.hours.from) <= minute && minute < toMin(c.hours.to))) return fail('outside_hours');
    const lines = order.data.lines.filter((l) => l.state === 'active');
    const subtotal = lines.reduce((a, l) => a + l.unitPrice * l.qty, 0);
    if (c.minOrder && subtotal < c.minOrder) return fail('below_minimum');
    const existing = order.data.discounts ?? [];
    if (existing.some((d) => d.ref === coupon.id)) return fail('already_applied');
    if (existing.length && (!c.stackable || existing.some((d) => d.source === 'coupon' && d.stackable === false)))
      return fail('not_stackable');
    if (c.maxRedemptions && c.used >= c.maxRedemptions) return fail('exhausted');
    if (c.firstOrderOnly || c.perCustomer || customer) {
      if (!customer && (c.firstOrderOnly || c.perCustomer)) return fail('customer_required');
      const mine = (
        await this.repo.listAll(ctx, 'redemption', { where: { couponId: coupon.id, customerId: customer.id } })
      ).filter((r) => r.data.status !== 'released');
      if (c.perCustomer && mine.length >= c.perCustomer) return fail('customer_limit_reached');
      if (c.firstOrderOnly && customer.data.stats.orders > 0) return fail('first_order_only');
    }
    if (customer) {
      const today = (await this.repo.listAll(ctx, 'redemption', { where: { customerId: customer.id } })).filter(
        (r) => r.data.status !== 'released' && r.data.businessDate === date,
      );
      if (today.length >= MAX_PER_CUSTOMER_PER_DAY) return fail('velocity_limit');
    }
    let amount = 0;
    if (c.type === 'pct' || c.type === 'happy_hour') amount = percentOf(subtotal, c.value);
    else if (c.type === 'amount') amount = Math.min(c.value, subtotal);
    else {
      const b = c.bogo;
      const buyUnits = lines.filter((l) => l.itemId === b.buyItemId).reduce((a, l) => a + l.qty, 0);
      const getId = b.getItemId ?? b.buyItemId;
      const getLines = lines.filter((l) => l.itemId === getId);
      const getUnits = getLines.reduce((a, l) => a + l.qty, 0);
      const sets = b.getItemId ? Math.floor(buyUnits / b.buyQty) : Math.floor(buyUnits / (b.buyQty + b.getQty));
      const free = Math.min(sets * b.getQty, getUnits);
      amount = free * (getLines[0]?.unitPrice ?? 0);
      if (!amount) return fail('bogo_not_satisfied');
    }
    if (c.maxDiscount) amount = Math.min(amount, c.maxDiscount);
    if (amount <= 0) return fail('no_discount');
    return { ok: true, amount, reason: null };
  }

  /** Apply a coupon code to an order. Records a redemption so limits hold even before the order completes. */
  async apply(ctx, orderId, code, customerId) {
    const coupon = (await this.repo.list(ctx, 'coupon', { where: { code }, limit: 1 })).items[0];
    if (!coupon) throw validation('Unknown coupon code');
    const order = await this.repo.require(ctx, 'order', orderId);
    customerId = assertOrderCustomer(ctx, order, customerId);
    const customer = customerId ? await this.repo.require(ctx, 'customer', customerId) : null;
    const r = await this.evaluate(ctx, coupon, order, customer);
    if (!r.ok) throw conflict(`Coupon cannot be applied: ${r.reason}`, { reason: r.reason });
    const tx = this.repo.tx(ctx);
    tx.insert(
      'redemption',
      {
        couponId: coupon.id,
        customerId: customerId ?? null,
        orderId,
        amount: r.amount,
        status: 'applied',
        businessDate: businessDate(ctx.now()),
      },
      { id: newId('RDM'), unique: [['redemption', `${coupon.id}:${orderId}`]] },
    );
    tx.update(coupon, (d) => ({ ...d, used: d.used + 1 }));
    await tx.commit();
    try {
      await this.orders.applyPromotion(ctx, orderId, {
        amount: r.amount,
        source: 'coupon',
        ref: coupon.id,
        label: `Coupon ${code}`,
      });
    } catch (e) {
      await this.release(ctx, orderId, coupon.id);
      throw e;
    }
    return { amount: r.amount };
  }

  /** Give a coupon use back (order cancelled or promotion removed). */
  async release(ctx, orderId, couponId) {
    const rs = await this.repo.listAll(ctx, 'redemption', { where: { couponId, orderId } });
    const r = rs.find((x) => x.data.status === 'applied');
    if (!r) return;
    const coupon = await this.repo.require(ctx, 'coupon', couponId);
    const tx = this.repo.tx(ctx);
    tx.update(r, { status: 'released' }, { audit: 'coupon.release' });
    tx.update(coupon, (d) => ({ ...d, used: Math.max(0, d.used - 1) }));
    await tx.commit();
  }

  /** Mark applied redemptions as redeemed when the order completes. */
  async onOrderCompleted(ctx, e) {
    for (const r of await this.repo.listAll(ctx, 'redemption', { where: { orderId: e.payload.orderId } })) {
      if (r.data.status !== 'applied') continue;
      const tx = this.repo.tx(ctx);
      tx.update(r, { status: 'redeemed' });
      await tx.commit();
    }
  }

  async onOrderCancelled(ctx, e) {
    for (const r of await this.repo.listAll(ctx, 'redemption', { where: { orderId: e.payload.orderId } }))
      if (r.data.status === 'applied') await this.release(ctx, e.payload.orderId, r.data.couponId);
  }

  /** Auto-apply promotions (happy hour etc.) that qualify for the order, best first, honouring stacking. */
  async autoApply(ctx, orderId, customerId) {
    const order = await this.repo.require(ctx, 'order', orderId);
    customerId = assertOrderCustomer(ctx, order, customerId);
    const customer = customerId ? await this.repo.get(ctx, 'customer', customerId) : null;
    const autos = (await this.repo.listAll(ctx, 'coupon', { where: { status: 'active' } })).filter((c) => c.data.auto);
    const scored = [];
    for (const c of autos) {
      const r = await this.evaluate(ctx, c, order, customer);
      if (r.ok) scored.push({ c, amount: r.amount });
    }
    scored.sort((a, b) => b.amount - a.amount);
    if (!scored[0]) return null;
    await this.apply(ctx, orderId, scored[0].c.data.code, customerId);
    return { code: scored[0].c.data.code, amount: scored[0].amount };
  }
}

/** Points, tiers, cashback and referrals. Balances live in the append-only `loyalty` and `wallet` ledgers. */
export const LOYALTY_DEFAULTS = {
  pointsPer100: 5, // points per Rs 100 of net spend
  pointValue: 25, // paise per point when redeemed
  maxRedeemBps: 3000, // at most 30% of an order can be paid with points
  tiers: [
    { name: 'base', minSpend: 0, multiplierBps: 10000, cashbackBps: 0 },
    { name: 'silver', minSpend: 300_000, multiplierBps: 12500, cashbackBps: 100 },
    { name: 'gold', minSpend: 1_000_000, multiplierBps: 15000, cashbackBps: 200 },
  ],
  referralBonus: 100,
};

export class Loyalty {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../ops/orders.js').Orders} orders */
  constructor(repo, orders, cfg = LOYALTY_DEFAULTS) {
    this.repo = repo;
    this.orders = orders;
    this.cfg = cfg;
  }

  tierFor(spend) {
    return [...this.cfg.tiers].reverse().find((t) => spend >= t.minSpend) ?? this.cfg.tiers[0];
  }

  /** Accrue points (and tier cashback) for a completed order. Idempotent per order. */
  async onOrderCompleted(ctx, e) {
    const { customerId, orderId, total } = e.payload;
    if (!customerId) return;
    const c = await this.repo.get(ctx, 'customer', customerId);
    if (!c) return;
    const order = await this.repo.require(ctx, 'order', orderId);
    const net =
      order.data.totals.payable -
      order.data.discounts.filter((d) => d.source === 'loyalty').reduce((a, d) => a + d.amount, 0);
    const tier = this.tierFor(c.data.stats.spend - total); // CRM stats already include this order, so rate it on prior spend
    const points = divRound(Math.floor(net / 10_000) * this.cfg.pointsPer100 * tier.multiplierBps, 10000);
    const cashback = percentOf(total, tier.cashbackBps);
    const tx = this.repo.tx(ctx);
    tx.raw({
      sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
      params: [ctx.tenantId, 'loyalty-accrue', orderId, customerId],
    });
    if (points > 0)
      tx.ledger('loyalty', { subject: customerId, qty: points, ref: orderId, data: { type: 'earn', tier: tier.name } });
    if (cashback > 0)
      tx.ledger('wallet', {
        subject: customerId,
        amount: cashback,
        ref: orderId,
        data: { type: 'cashback', tier: tier.name },
      });
    const next = this.tierFor(c.data.stats.spend);
    if (next.name !== c.data.tier) tx.update(c, { tier: next.name }, { audit: 'customer.tier' });
    try {
      await tx.commit();
    } catch (err) {
      if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
    }
  }

  /** Pay part of an order with points. */
  async redeem(ctx, orderId, customerId, points) {
    requirePerm(ctx, 'orders.update');
    if (!Number.isInteger(points) || points <= 0) throw validation('Points must be a positive integer');
    const order = await this.repo.require(ctx, 'order', orderId);
    assertOrderCustomer(ctx, order, customerId, true);
    if (order.data.customerId !== customerId) throw validation('Order belongs to another customer');
    if (order.data.discounts.some((d) => d.source === 'loyalty'))
      throw conflict('Points were already redeemed on this order');
    const bal = await this.repo.ledgerBalance(ctx, 'loyalty', customerId);
    if (bal.qty < points) throw conflict('Not enough points', { balance: bal.qty });
    const amount = points * this.cfg.pointValue;
    const cap = percentOf(order.data.totals.gross, this.cfg.maxRedeemBps);
    if (amount > cap)
      throw conflict('Redemption exceeds the allowed share of the order', {
        maxPoints: Math.floor(cap / this.cfg.pointValue),
      });
    await this.orders.applyPromotion(ctx, orderId, {
      amount,
      source: 'loyalty',
      ref: `points:${points}`,
      label: `${points} points`,
      stage: (tx) =>
        tx.ledgerDebit('loyalty', { subject: customerId, qty: -points, ref: orderId, data: { type: 'redeem' } }),
    });
    return { amount };
  }

  /** Points given back if an order that used them is cancelled. */
  async onOrderCancelled(ctx, e) {
    const order = await this.repo.get(ctx, 'order', e.payload.orderId);
    const d = order?.data.discounts.find((x) => x.source === 'loyalty');
    if (!d || !order?.data.customerId) return;
    const points = Number(String(d.ref).split(':')[1]);
    const tx = this.repo.tx(ctx);
    tx.raw({
      sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
      params: [ctx.tenantId, 'loyalty-reverse', order.id, order.data.customerId],
    });
    tx.ledger('loyalty', { subject: order.data.customerId, qty: points, ref: order.id, data: { type: 'reversal' } });
    try {
      await tx.commit();
    } catch (err) {
      if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
    }
  }

  /** Use wallet cashback as a payment discount. */
  async walletBalance(ctx, customerId) {
    return (await this.repo.ledgerBalance(ctx, 'wallet', customerId)).amount;
  }

  /** Pay part of an order from cashback balance (up to the order value and the balance). */
  async redeemWallet(ctx, orderId, customerId, amount) {
    requirePerm(ctx, 'orders.update');
    if (!Number.isInteger(amount) || amount <= 0) throw validation('Amount must be a positive integer');
    const order = await this.repo.require(ctx, 'order', orderId);
    assertOrderCustomer(ctx, order, customerId, true);
    if (order.data.customerId !== customerId) throw validation('Order belongs to another customer');
    if (order.data.discounts.some((d) => d.source === 'wallet'))
      throw conflict('Wallet was already used on this order');
    const balance = await this.walletBalance(ctx, customerId);
    if (amount > balance) throw conflict('Not enough wallet balance', { balance });
    if (amount > order.data.totals.gross) throw validation('Amount exceeds the order value');
    await this.orders.applyPromotion(ctx, orderId, {
      amount,
      source: 'wallet',
      ref: `wallet:${amount}`,
      label: 'Wallet cashback',
      stage: (tx) =>
        tx.ledgerDebit('wallet', { subject: customerId, amount: -amount, ref: orderId, data: { type: 'redeem' } }),
    });
  }

  /** Referral: the referee quotes the referrer's code; both earn points when the referee's first order completes. */
  async refer(ctx, refereeId, code) {
    requirePerm(ctx, 'crm.write');
    const referrer = (await this.repo.listAll(ctx, 'customer', {})).find((c) => c.data.referralCode === code);
    if (!referrer) throw validation('Unknown referral code');
    if (referrer.id === refereeId) throw validation('You cannot refer yourself');
    const referee = await this.repo.require(ctx, 'customer', refereeId);
    if (referee.data.stats.orders > 0) throw conflict('Referral codes are for new customers only');
    const tx = this.repo.tx(ctx);
    tx.insert(
      'referral',
      { referrerId: referrer.id, refereeId, status: 'pending' },
      { id: newId('RFL'), unique: [['referral-referee', refereeId]], audit: 'referral.create' },
    );
    await tx.commit();
  }

  async onFirstOrder(ctx, e) {
    const { customerId } = e.payload;
    if (!customerId) return;
    const cust = await this.repo.get(ctx, 'customer', customerId);
    if (!cust || cust.data.stats.orders !== 1) return;
    const refs = await this.repo.listAll(ctx, 'referral', { where: { refereeId: customerId, status: 'pending' } });
    for (const r of refs) {
      const tx = this.repo.tx(ctx);
      tx.update(r, { status: 'rewarded' }, { audit: 'referral.reward' });
      tx.ledger('loyalty', {
        subject: r.data.referrerId,
        qty: this.cfg.referralBonus,
        ref: r.id,
        data: { type: 'referral', role: 'referrer' },
      });
      tx.ledger('loyalty', {
        subject: customerId,
        qty: this.cfg.referralBonus,
        ref: r.id,
        data: { type: 'referral', role: 'referee' },
      });
      await tx.commit();
    }
  }
}
