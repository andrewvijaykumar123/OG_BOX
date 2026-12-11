import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { systemCtx } from '../kernel/events.js';
import { divRound } from '../kernel/money.js';
import { requirePerm } from '../iam/rbac.js';

export const RES_DEFAULTS = {
  slotMin: 30,
  openMin: 11 * 60,
  closeMin: 23 * 60,
  defaultDurationMin: 90,
  maxParty: 12,
  depositPerGuest: 10_000,
  depositFromParty: 6,
  holdMin: 15,
  graceMin: 15,
  termsVersion: '2026-12',
  cancellation: [
    { beforeHours: 24, refundBps: 10_000 },
    { beforeHours: 2, refundBps: 5_000 },
  ],
  avgTurnMin: 45,
  waitlistResponseMin: 10,
};

const createSchema = s.obj({
  name: s.str({ min: 1, max: 80 }),
  phone: s.str({ min: 8, max: 20 }),
  partySize: s.int({ min: 1, max: 40 }),
  date: s.str({ re: /^\d{4}-\d{2}-\d{2}$/ }),
  startMin: s.int({ min: 0, max: 1439 }),
  durationMin: s.opt(s.int({ min: 30, max: 300 })),
  notes: s.opt(s.str({ max: 200 })),
  termsVersion: s.str({ max: 20 }),
});

/** Escape ICS text values and fold lines at 75 octets (RFC 5545). */
const icsText = (v) =>
  String(v).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}
const icsStamp = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** Build a VCALENDAR with one VEVENT. Times are UTC; `startMs`/`endMs` are absolute instants. */
export function toIcs({ uid, summary, description, location, startMs, endMs, nowMs }) {
  return `${[
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OG Box//Reservations//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsStamp(nowMs)}`,
    `DTSTART:${icsStamp(startMs)}`,
    `DTEND:${icsStamp(endMs)}`,
    `SUMMARY:${icsText(summary)}`,
    `DESCRIPTION:${icsText(description)}`,
    `LOCATION:${icsText(location)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ]
    .map(fold)
    .join('\r\n')}\r\n`;
}

/** Local (outlet) date and minute-of-day to a UTC instant. */
export const localToMs = (date, minute, offsetMin) => Date.parse(`${date}T00:00:00Z`) + (minute - offsetMin) * 60_000;

/** Table reservations with deposits, conflict-free slot holds, reminders, no-shows, waitlist and calendar export. */
export class Reservations {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ customers: import('../engage/customers.js').Customers, payments: import('../pay/payments.js').Payments, tables: import('../ops/tables.js').Tables, notifications: import('../engage/notifications.js').Notifications }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    deps.payments.registerPurpose('reservation_deposit', {
      onSucceeded: async (ctx, payment, tx) => {
        const r = await this.repo.require(ctx, 'reservation', payment.data.refId);
        if (r.data.status === 'requested' && payment.data.amount >= r.data.depositAmount)
          tx.update(
            r,
            { status: 'confirmed', depositPaymentId: payment.id, confirmedAt: new Date(ctx.now()).toISOString() },
            { audit: 'reservation.confirm' },
          );
        else tx.update(r, { depositPaymentId: payment.id });
      },
    });
  }

  async #policy(ctx, outletId) {
    const o = await this.repo.require(ctx, 'outlet', outletId);
    return { outlet: o, p: { ...RES_DEFAULTS, ...(o.data.policy?.reservations ?? {}) } };
  }

  #slots(startMin, durationMin, slotMin) {
    const out = [];
    for (let m = Math.floor(startMin / slotMin) * slotMin; m < startMin + durationMin; m += slotMin)
      out.push(m / slotMin);
    return out;
  }

  /**
   * Book a table. Slot holds are unique keys per table and 30-minute slot, so two people can never hold the same
   * table at the same time even under concurrent requests. Parties needing a deposit stay `requested` until paid.
   */
  async create(ctx, outletId, input) {
    requirePerm(ctx, 'orders.create', outletId);
    const d = parse(createSchema, input);
    const { outlet, p } = await this.#policy(ctx, outletId);
    const off = outlet.data.utcOffsetMin;
    if (d.termsVersion !== p.termsVersion)
      throw validation('Please accept the current reservation terms', { termsVersion: p.termsVersion });
    if (d.partySize > p.maxParty) throw validation(`Parties above ${p.maxParty} should book an event`);
    const duration = d.durationMin ?? p.defaultDurationMin;
    if (d.startMin < p.openMin || d.startMin + duration > p.closeMin) throw validation('Outside reservation hours');
    const startMs = localToMs(d.date, d.startMin, off);
    if (startMs < ctx.now()) throw validation('Reservations must be in the future');
    const slots = this.#slots(d.startMin, duration, p.slotMin);
    const tables = (await this.repo.listAll(ctx, 'table', { outletId }))
      .filter((t) => t.data.seats >= d.partySize)
      .sort((a, b) => a.data.seats - b.data.seats || a.data.code.localeCompare(b.data.code));
    if (!tables.length) throw conflict('No table is large enough for this party');
    const deposit = d.partySize >= p.depositFromParty ? p.depositPerGuest * d.partySize : 0;
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const cust = await this.d.customers.upsert(sys, { name: d.name, phone: d.phone });
    for (const t of tables) {
      const tx = this.repo.tx(ctx);
      const r = tx.insert(
        'reservation',
        {
          customerId: cust.id,
          name: d.name,
          partySize: d.partySize,
          date: d.date,
          startMin: d.startMin,
          durationMin: duration,
          tableId: t.id,
          tableCode: t.data.code,
          status: deposit ? 'requested' : 'confirmed',
          depositAmount: deposit,
          depositPaymentId: null,
          holdUntil: deposit ? new Date(ctx.now() + p.holdMin * 60_000).toISOString() : null,
          notes: sanitizeText(d.notes ?? '', 200),
          slots,
          terms: { version: d.termsVersion, at: new Date(ctx.now()).toISOString(), ip: ctx.ip ?? null },
          reminders: [],
          createdBy: ctx.actor.id,
        },
        { id: newId('RSV'), outletId, audit: 'reservation.create' },
      );
      for (const sl of slots)
        tx.raw({
          sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
          params: [ctx.tenantId, 'res-slot', `${t.id}:${d.date}:${sl}`, r.id],
        });
      try {
        await tx.commit();
        return r;
      } catch (e) {
        if (!(e.code === 'conflict' && e.details?.reason === 'duplicate')) throw e;
      }
    }
    throw conflict('No table is free at that time; try another time or join the waitlist', {
      reason: 'no_availability',
    });
  }

  async #release(tx, ctx, r) {
    for (const sl of r.data.slots)
      tx.raw({
        sql: "DELETE FROM unique_keys WHERE tenant_id = ? AND scope = 'res-slot' AND key = ?",
        params: [ctx.tenantId, `${r.data.tableId}:${r.data.date}:${sl}`],
      });
  }

  /** Deposits not paid within the hold time give the table back. */
  async expireHolds(ctx, outletId) {
    requirePerm(ctx, 'reservations.manage', outletId);
    let n = 0;
    for (const r of await this.repo.listAll(ctx, 'reservation', { outletId, where: { status: 'requested' } })) {
      if (!r.data.holdUntil || Date.parse(r.data.holdUntil) > ctx.now()) continue;
      const tx = this.repo.tx(ctx);
      tx.update(
        r,
        { status: 'cancelled', cancelReason: 'Deposit not paid in time' },
        { audit: 'reservation.hold_expired' },
      );
      await this.#release(tx, ctx, r);
      await tx.commit();
      n++;
    }
    return n;
  }

  /** Refund share (basis points) for cancelling `hoursBefore` the start, from the outlet's cancellation policy. */
  static refundBps(policy, hoursBefore) {
    const rule = [...policy.cancellation]
      .sort((a, b) => b.beforeHours - a.beforeHours)
      .find((c) => hoursBefore >= c.beforeHours);
    return rule?.refundBps ?? 0;
  }

  async cancel(ctx, id, { reason, byStaff = false }) {
    const r = await this.repo.require(ctx, 'reservation', id);
    const outletId = /** @type {string} */ (r.outletId);
    requirePerm(ctx, byStaff ? 'reservations.manage' : 'orders.create', outletId);
    if (!['requested', 'confirmed'].includes(r.data.status)) throw conflict(`Reservation is ${r.data.status}`);
    if (!byStaff && ctx.actor.kind === 'customer' && r.data.customerId !== ctx.actor.id)
      throw forbidden('Not your reservation');
    const { outlet, p } = await this.#policy(ctx, outletId);
    const hours = (localToMs(r.data.date, r.data.startMin, outlet.data.utcOffsetMin) - ctx.now()) / 3_600_000;
    const bps = byStaff ? 10_000 : Reservations.refundBps(p, hours);
    const paid = r.data.depositPaymentId ? await this.repo.require(ctx, 'payment', r.data.depositPaymentId) : null;
    const refund = paid ? divRound(paid.data.amount * bps, 10_000) : 0;
    const tx = this.repo.tx(ctx);
    tx.update(
      r,
      {
        status: 'cancelled',
        cancelReason: sanitizeText(reason ?? '', 120),
        refundBps: paid ? bps : null,
        cancelledAt: new Date(ctx.now()).toISOString(),
      },
      { audit: 'reservation.cancel' },
    );
    await this.#release(tx, ctx, r);
    await tx.commit();
    if (paid && refund > 0)
      await this.d.payments.refundByPolicy(
        ctx,
        paid.id,
        refund,
        `Reservation cancelled (${bps / 100}% refund per policy)`,
      );
    return { refund, refundBps: paid ? bps : 0 };
  }

  /** Guest did not arrive within the grace period: the table is released and the deposit is kept. */
  async markNoShow(ctx, id) {
    const r = await this.repo.require(ctx, 'reservation', id);
    const outletId = /** @type {string} */ (r.outletId);
    requirePerm(ctx, 'reservations.manage', outletId);
    const { outlet, p } = await this.#policy(ctx, outletId);
    if (r.data.status !== 'confirmed') throw conflict(`Reservation is ${r.data.status}`);
    if (ctx.now() < localToMs(r.data.date, r.data.startMin, outlet.data.utcOffsetMin) + p.graceMin * 60_000)
      throw conflict('The grace period has not ended');
    const tx = this.repo.tx(ctx);
    tx.update(r, { status: 'no_show', depositForfeited: r.data.depositAmount }, { audit: 'reservation.no_show' });
    await this.#release(tx, ctx, r);
    await tx.commit();
  }

  /** Seat a confirmed reservation: opens a table session. */
  async seat(ctx, id) {
    const r = await this.repo.require(ctx, 'reservation', id);
    requirePerm(ctx, 'tables.update', r.outletId ?? undefined);
    if (r.data.status !== 'confirmed') throw conflict(`Reservation is ${r.data.status}`);
    const session = await this.d.tables.openSession(ctx, r.data.tableId, { guests: r.data.partySize });
    const tx = this.repo.tx(ctx);
    tx.update(r, { status: 'seated', sessionId: session.id }, { audit: 'reservation.seat' });
    await tx.commit();
    return session;
  }

  /** Reminder messages for reservations starting within `withinHours`; each is sent once. */
  async sendReminders(ctx, outletId, { withinHours = 3, template = 'reservation_reminder' } = /** @type {any} */ ({})) {
    requirePerm(ctx, 'reservations.manage', outletId);
    const { outlet } = await this.#policy(ctx, outletId);
    let sent = 0;
    for (const r of await this.repo.listAll(ctx, 'reservation', { outletId, where: { status: 'confirmed' } })) {
      const start = localToMs(r.data.date, r.data.startMin, outlet.data.utcOffsetMin);
      if (r.data.reminders.length || start < ctx.now() || start - ctx.now() > withinHours * 3_600_000) continue;
      const hh = String(Math.floor(r.data.startMin / 60)).padStart(2, '0');
      const n = await this.d.notifications.send(ctx, {
        customerId: r.data.customerId,
        template,
        params: [outlet.data.name, `${hh}:${String(r.data.startMin % 60).padStart(2, '0')}`],
        orderId: null,
      });
      const tx = this.repo.tx(ctx);
      tx.update(r, (x) => ({
        ...x,
        reminders: [...x.reminders, { at: new Date(ctx.now()).toISOString(), status: n.data.status }],
      }));
      await tx.commit();
      if (n.data.status === 'sent') sent++;
    }
    return sent;
  }

  /** iCalendar (.ics) for a reservation. */
  async ics(ctx, id) {
    const r = await this.repo.require(ctx, 'reservation', id);
    const outlet = await this.repo.require(ctx, 'outlet', /** @type {string} */ (r.outletId));
    const startMs = localToMs(r.data.date, r.data.startMin, outlet.data.utcOffsetMin);
    return toIcs({
      uid: `${r.id}@ayini`,
      summary: `Table at ${outlet.data.name}`,
      description: `Party of ${r.data.partySize}. Table ${r.data.tableCode}.`,
      location: `${outlet.data.name}, ${outlet.data.tax.address}`,
      startMs,
      endMs: startMs + r.data.durationMin * 60_000,
      nowMs: ctx.now(),
    });
  }

  // ---- waitlist -----------------------------------------------------------------------------------

  async joinWaitlist(ctx, outletId, { name, phone, partySize }) {
    requirePerm(ctx, 'orders.create', outletId);
    if (!name || !phone || !Number.isInteger(partySize) || partySize < 1 || partySize > 20)
      throw validation('Invalid waitlist entry');
    const { p } = await this.#policy(ctx, outletId);
    const ahead = await this.repo.count(ctx, 'waitlist', { outletId, where: { status: 'waiting' } });
    const tables = Math.max(1, await this.repo.count(ctx, 'table', { outletId }));
    const sys = systemCtx(ctx.tenantId, ctx.now);
    const cust = await this.d.customers.upsert(sys, { name, phone });
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'waitlist',
      {
        customerId: cust.id,
        name: sanitizeText(name, 80),
        partySize,
        status: 'waiting',
        quotedWaitMin: Math.ceil(((ahead + 1) / tables) * p.avgTurnMin),
        joinedAt: new Date(ctx.now()).toISOString(),
      },
      { id: newId('WTL'), outletId, audit: 'waitlist.join' },
    );
    await tx.commit();
    return e;
  }

  /** A table freed up: notify the first waiting party it fits. */
  async notifyNext(ctx, outletId, tableId, template = 'table_ready') {
    requirePerm(ctx, 'reservations.manage', outletId);
    const table = await this.repo.require(ctx, 'table', tableId);
    const next = (await this.repo.listAll(ctx, 'waitlist', { outletId, where: { status: 'waiting' } }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .find((w) => w.data.partySize <= table.data.seats);
    if (!next) return null;
    const tx = this.repo.tx(ctx);
    tx.update(
      next,
      { status: 'notified', notifiedAt: new Date(ctx.now()).toISOString(), tableId },
      { audit: 'waitlist.notify' },
    );
    await tx.commit();
    await this.d.notifications.send(ctx, {
      customerId: next.data.customerId,
      template,
      params: [next.data.name],
      orderId: null,
    });
    return next.id;
  }

  /** Parties that did not respond in time leave the list. */
  async expireNotified(ctx, outletId) {
    requirePerm(ctx, 'reservations.manage', outletId);
    const { p } = await this.#policy(ctx, outletId);
    let n = 0;
    for (const w of await this.repo.listAll(ctx, 'waitlist', { outletId, where: { status: 'notified' } })) {
      if (ctx.now() - Date.parse(w.data.notifiedAt) < p.waitlistResponseMin * 60_000) continue;
      const tx = this.repo.tx(ctx);
      tx.update(w, { status: 'left', reason: 'no_response' }, { audit: 'waitlist.expire' });
      await tx.commit();
      n++;
    }
    return n;
  }

  async seatFromWaitlist(ctx, waitId) {
    const w = await this.repo.require(ctx, 'waitlist', waitId);
    requirePerm(ctx, 'tables.update', w.outletId ?? undefined);
    if (w.data.status !== 'notified') throw conflict('Party has not been notified');
    const session = await this.d.tables.openSession(ctx, w.data.tableId, { guests: w.data.partySize });
    const tx = this.repo.tx(ctx);
    tx.update(w, { status: 'seated', sessionId: session.id }, { audit: 'waitlist.seat' });
    await tx.commit();
    return session;
  }
}
