import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seed } from '../fixtures.js';
import { makeCtx } from '../../src/iam/rbac.js';
import { Events } from '../../src/guest/events.js';
import { Reservations } from '../../src/guest/reservations.js';

const guestCtx = (f, id = 'guest-x') =>
  makeCtx({
    tenantId: f.tenantId,
    now: f.w.now,
    actor: { id, role: 'customer', kind: 'customer', outlets: [f.o1.id], perms: new Set(['orders.create']) },
  });
const hook = async (f, e) =>
  f.p.payments.handleWebhook({ tenantId: f.tenantId, provider: 'sandbox', ...(await f.sandbox.signedEvent(e)) });
const TERMS = '2026-12';

async function payDeposit(f, ctx, purpose, refId, amount, id) {
  const { paymentId } = await f.p.payments.initiateDeposit(ctx, f.o1.id, {
    purpose,
    refId,
    amount,
    provider: 'sandbox',
    returnUrl: 'https://ogbox.pages.dev/done',
  });
  const pay = await f.p.repo.require(f.owner, 'payment', paymentId);
  assert.deepEqual(await hook(f, { id, type: 'payment.succeeded', providerRef: pay.data.providerRef, amount }), {
    status: 'applied',
  });
  return pay;
}

test('E2E 5a: reservation deposit -> confirmation -> cancellation refund by policy; no double booking', async () => {
  const f = await seed();
  const { p, owner, staff, o1 } = f;
  await p.tables.create(owner, o1.id, { code: 'B1', area: 'banquet', seats: 10 });
  const guest = guestCtx(f);
  const book = (extra = {}) =>
    p.reservations.create(guest, o1.id, {
      name: 'Asha',
      phone: '9876500001',
      partySize: 8,
      date: '2026-12-10',
      startMin: 19 * 60,
      termsVersion: TERMS,
      ...extra,
    });

  await assert.rejects(book({ termsVersion: 'old' }), /accept the current reservation terms/);
  await assert.rejects(book({ date: '2026-12-01' }), /future/);
  await assert.rejects(book({ startMin: 8 * 60 }), /Outside reservation hours/);
  await assert.rejects(book({ partySize: 30 }), /should book an event/);

  const r = await book();
  assert.deepEqual([r.data.status, r.data.depositAmount, r.data.tableCode], ['requested', 80_000, 'B1']);
  await assert.rejects(
    book({ startMin: 20 * 60 }),
    (e) => e.details?.reason === 'no_availability',
    'overlapping slot on the only big table',
  );
  const pay = await payDeposit(f, guest, 'reservation_deposit', r.id, 80_000, 'dep-1');
  assert.equal((await p.repo.require(owner, 'reservation', r.id)).data.status, 'confirmed');
  assert.equal((await p.repo.require(owner, 'reservation', r.id)).data.depositPaymentId, pay.id);

  // calendar export
  const ics = await p.reservations.ics(staff.mgr1, r.id);
  assert.ok(
    ics.includes('DTSTART:20261210T133000Z') &&
      ics.includes('DTEND:20261210T150000Z') &&
      ics.endsWith('\r\n') &&
      ics.includes('SUMMARY:Table at OG Box Chennai'),
  );
  assert.ok(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75));

  // customer cancels 3 days before: full refund; the slot is bookable again
  const out = await p.reservations.cancel(guestCtx(f, r.data.customerId), r.id, { reason: 'Plans changed' });
  assert.deepEqual(out, { refund: 80_000, refundBps: 10_000 });
  await p.bus.drainAll();
  const refund = (await p.repo.listAll(owner, 'refund', { outletId: o1.id }))[0];
  assert.equal(f.sandbox.refunds[0].amount, 80_000);
  assert.equal(refund.data.orderId, null);
  await hook(f, {
    id: 'ref-1',
    type: 'refund.processed',
    providerRef: pay.data.providerRef,
    refundRef: refund.data.providerRefundRef,
    amount: 80_000,
  });
  assert.equal((await p.repo.require(owner, 'refund', refund.id)).data.status, 'completed');
  assert.equal((await p.repo.require(owner, 'payment', pay.id)).data.refunded, 80_000);
  const again = await book();
  assert.equal(again.data.status, 'requested');

  // late cancellation (1 hour before) forfeits the deposit under the default policy
  await payDeposit(f, guest, 'reservation_deposit', again.id, 80_000, 'dep-2');
  f.w.tick(3 * 86_400_000 + 5 * 3_600_000 + 30 * 60_000); // 2026-12-10 18:00 IST
  const late = await p.reservations.cancel(guestCtx(f, again.data.customerId), again.id, { reason: 'Running late' });
  assert.deepEqual(late, { refund: 0, refundBps: 0 });
  await assert.rejects(p.reservations.cancel(guestCtx(f, 'someone-else'), again.id, { reason: 'x' }), /cancelled/);
});

test('reservations: hold expiry, no-show forfeits, reminders, seating, waitlist', async () => {
  const f = await seed();
  const { p, owner, staff, o1, wa } = f;
  await p.tables.create(owner, o1.id, { code: 'B1', area: 'banquet', seats: 10 });
  const guest = guestCtx(f);
  const mk = (extra = {}) =>
    p.reservations.create(guest, o1.id, {
      name: 'Ravi',
      phone: '9876500002',
      partySize: 2,
      date: '2026-12-07',
      startMin: 19 * 60,
      termsVersion: TERMS,
      ...extra,
    });
  // unpaid big-party hold expires and frees the slot
  const held = await mk({ partySize: 9, startMin: 20 * 60 });
  assert.equal(held.data.status, 'requested');
  f.w.tick(16 * 60_000);
  assert.equal(await p.reservations.expireHolds(staff.mgr1, o1.id), 1);
  assert.equal((await p.repo.require(owner, 'reservation', held.id)).data.status, 'cancelled');
  assert.equal((await mk({ partySize: 9, startMin: 20 * 60 })).data.status, 'requested');

  // confirmed without deposit; reminder goes out once within 3 hours
  for (const t of [
    { name: 'reservation_reminder', body: 'Reminder: {{1}} at {{2}}.' },
    { name: 'table_ready', body: 'Hi {{1}}, your table is ready.' },
  ]) {
    const tpl = await p.notifications.saveTemplate(staff.mkt1, { ...t, language: 'en', category: 'utility' });
    await p.notifications.submitTemplate(staff.mkt1, tpl.id);
    await p.notifications.handleWebhook({
      tenantId: f.tenantId,
      ...(await wa.signed([{ type: 'template_status', name: t.name, status: 'approved' }])),
    });
  }
  const r = await mk();
  assert.equal(r.data.status, 'confirmed');
  f.w.tick(3_600_000 * 3.5);
  assert.equal(await p.reservations.sendReminders(staff.mgr1, o1.id, { withinHours: 6 }), 1);
  assert.equal(await p.reservations.sendReminders(staff.mgr1, o1.id, { withinHours: 6 }), 0, 'sent only once');
  assert.deepEqual(wa.sent.at(-1).params, ['OG Box Chennai', '19:00']);

  // no-show only after the grace period; slot is released
  await assert.rejects(p.reservations.markNoShow(staff.mgr1, r.id), /grace period/);
  f.w.tick(3.5 * 3_600_000); // 19:16 IST, past the 15-minute grace after the 19:00 slot
  await p.reservations.markNoShow(staff.mgr1, r.id);
  assert.equal((await p.repo.require(owner, 'reservation', r.id)).data.status, 'no_show');

  // seat a confirmed booking
  const r2 = await mk({ startMin: 21 * 60 });
  const session = await p.reservations.seat(staff.cap1, r2.id);
  assert.equal((await p.repo.require(owner, 'reservation', r2.id)).data.status, 'seated');
  assert.equal(session.data.guests, 2);

  // waitlist: quoted wait, notify the first party that fits, expiry on no response
  const w1 = await p.reservations.joinWaitlist(guest, o1.id, {
    name: 'Group of six',
    phone: '9876500003',
    partySize: 6,
  });
  const w2 = await p.reservations.joinWaitlist(guest, o1.id, { name: 'Couple', phone: '9876500004', partySize: 2 });
  assert.ok(w2.data.quotedWaitMin >= w1.data.quotedWaitMin);
  const freed = (await p.repo.listAll(owner, 'table', { outletId: o1.id })).find((t) => t.data.code === 'T3');
  assert.equal(await p.reservations.notifyNext(staff.mgr1, o1.id, freed.id), w2.id, 'six does not fit a 4-seater');
  f.w.tick(11 * 60_000);
  assert.equal(await p.reservations.expireNotified(staff.mgr1, o1.id), 1);
  assert.equal((await p.repo.require(owner, 'waitlist', w2.id)).data.status, 'left');
});

test('E2E 5b: event quote -> approval -> terms -> deposit -> confirmation -> cancellation refund', async () => {
  const f = await seed();
  const { p, owner, staff, o1 } = f;
  const pkg = await p.events.savePackage(staff.mgr1, {
    name: 'Birthday Bash',
    basePrice: 500_000,
    perGuestPrice: 30_000,
    minGuests: 10,
    maxGuests: 60,
    durationMin: 180,
    rateBps: 1800,
    addOns: [
      { id: 'dj', name: 'DJ', price: 800_000 },
      { id: 'cake', name: 'Cake', price: 20_000, perGuest: true },
    ],
  });
  const guest = guestCtx(f);
  const req = (extra = {}) =>
    p.events.request(guest, o1.id, {
      packageId: pkg.id,
      name: 'Meera',
      phone: '9876500005',
      date: '2026-12-20',
      startMin: 18 * 60,
      guests: 20,
      addOns: ['dj', 'cake'],
      ...extra,
    });
  await assert.rejects(req({ guests: 5 }), /takes 10-60 guests/);
  await assert.rejects(req({ addOns: ['fireworks'] }), /Unknown add-on/);
  const b = await req();
  // 5000 + 20 x 300 + 8000 + 20 x 200 = 23000 before GST; 18% GST
  assert.equal(b.data.quote.totals.taxable, 2_300_000);
  assert.equal(b.data.quote.totals.cgst + b.data.quote.totals.sgst, 414_000);
  assert.equal(b.data.quote.totals.payable, 2_714_000);
  assert.equal(b.data.depositDue, 814_200);
  await assert.rejects(req({ startMin: 19 * 60 }), (e) => e.details?.reason === 'venue_conflict');
  assert.equal(Events.quote(pkg.data, 20, []).totals.payable, 1_298_000, 'quote helper is pure');

  // confirmation needs all of: approval, accepted terms, deposit paid
  await assert.rejects(p.events.approve(staff.cash1, b.id), /Missing permission/);
  await p.events.approve(staff.mgr1, b.id);
  await assert.rejects(p.events.acceptTerms(guest, b.id, TERMS), /Not your booking/);
  const mine = guestCtx(f, b.data.customerId);
  await assert.rejects(p.events.acceptTerms(mine, b.id, 'v0'), /current event terms/);
  await payDeposit(f, mine, 'event_deposit', b.id, 814_200, 'evdep-1');
  assert.equal((await p.repo.require(owner, 'event_booking', b.id)).data.status, 'requested', 'terms still missing');
  await p.events.acceptTerms(mine, b.id, TERMS);
  const done = await p.repo.require(owner, 'event_booking', b.id);
  assert.deepEqual([done.data.status, done.data.terms.version], ['confirmed', TERMS]);
  assert.ok((await p.events.ics(staff.mgr1, b.id)).includes('DTSTART:20261220T123000Z'));
  await p.bus.drainAll();

  // cancelling 13 days ahead refunds 50% of the deposit; the venue is free again
  const out = await p.events.cancel(mine, b.id, { reason: 'Venue changed' });
  assert.deepEqual(out, { refund: 407_100, refundBps: 5000 });
  assert.equal((await req()).data.status, 'requested');
  const cn = await p.repo.listAll(owner, 'refund', { outletId: o1.id });
  assert.equal(cn[0].data.amount, 407_100);
  assert.equal(cn[0].data.reason.includes('50% refund'), true);
});

test('event holds lapse, staff cancellations refund in full, rejected requests free the venue', async () => {
  const f = await seed();
  const { p, owner, staff, o1 } = f;
  const pkg = await p.events.savePackage(staff.mgr1, {
    name: 'Meetup',
    basePrice: 100_000,
    perGuestPrice: 0,
    minGuests: 5,
    maxGuests: 30,
    durationMin: 120,
    rateBps: 1800,
  });
  const guest = guestCtx(f);
  const req = (date = '2026-12-21') =>
    p.events.request(guest, o1.id, {
      packageId: pkg.id,
      name: 'Dev',
      phone: '9876500006',
      date,
      startMin: 12 * 60,
      guests: 10,
    });
  const a = await req();
  f.w.tick(61 * 60_000);
  assert.equal(await p.events.expireHolds(staff.mgr1, o1.id), 1);
  const b = await req();
  await p.events.reject(staff.mgr1, b.id, 'Closed for maintenance');
  const c = await req();
  await p.events.approve(staff.mgr1, c.id);
  const mine = guestCtx(f, c.data.customerId);
  await p.events.acceptTerms(mine, c.id, TERMS);
  const cash = await p.payments.takeDeposit(staff.mgr1, o1.id, {
    purpose: 'event_deposit',
    refId: c.id,
    amount: c.data.depositDue,
    method: 'card',
    reference: 'AUTH1',
  });
  assert.equal((await p.repo.require(owner, 'event_booking', c.id)).data.status, 'confirmed');
  const out = await p.events.cancel(staff.mgr1, c.id, { reason: 'Restaurant closed', byStaff: true });
  assert.equal(out.refundBps, 10_000);
  assert.equal((await p.repo.require(owner, 'payment', cash.id)).data.refunded, c.data.depositDue);
  await p.events.complete(staff.mgr1, (await req('2026-12-22')).id).catch((e) => assert.match(e.message, /requested/));
  void a;
  assert.equal(
    Reservations.refundBps(
      {
        cancellation: [
          { beforeHours: 24, refundBps: 10_000 },
          { beforeHours: 2, refundBps: 5_000 },
        ],
      },
      3,
    ),
    5000,
  );
});

test('parking tokens and kids play sessions with timers and audit trail', async () => {
  const f = await seed();
  const { p, owner, staff, o1 } = f;
  const t = await p.amenities.issueParking(staff.cap1, o1.id, { plate: 'tn 09 ab 1234', name: 'Arun' });
  assert.equal(t.data.plate, 'TN09AB1234');
  await assert.rejects(p.amenities.issueParking(staff.cap1, o1.id, { plate: 'TN09AB1234' }), /Duplicate/);
  await assert.rejects(p.amenities.issueParking(staff.cap1, o1.id, { plate: 'x' }), /Invalid vehicle/);
  await p.amenities.returnParking(staff.cap1, t.id);
  await assert.rejects(p.amenities.returnParking(staff.cap1, t.id), /already returned/);
  assert.equal(
    (await p.amenities.issueParking(staff.cap1, o1.id, { plate: 'TN09AB1234' })).data.status,
    'issued',
    'plate can park again after return',
  );

  const play = await p.amenities.requestPlay(guestCtx(f), o1.id, { parent: 'Priya', children: 2, minutes: 30 });
  await assert.rejects(p.amenities.startPlay(staff.cap1, play.id), /requested/);
  await p.amenities.approvePlay(staff.cap1, play.id);
  await p.amenities.startPlay(staff.cap1, play.id);
  f.w.tick(20 * 60_000);
  assert.deepEqual(await p.amenities.overtime(staff.cap1, o1.id), []);
  f.w.tick(15 * 60_000);
  assert.equal((await p.amenities.overtime(staff.cap1, o1.id))[0].overMin, 5);
  const ended = await p.amenities.endPlay(staff.cap1, play.id);
  assert.deepEqual([ended.data.playedMs, ended.data.overtimeMs], [35 * 60_000, 5 * 60_000]);
  const trail = (await p.repo.auditFor(owner, { kind: 'play_session', id: play.id })).map((a) => a.action);
  assert.deepEqual(trail, ['play.request', 'play.approve', 'play.start', 'play.end']);
  await assert.rejects(
    p.amenities.requestPlay(guestCtx(f), o1.id, { parent: 'P', children: 9 }),
    /above 6|out of range|above/,
  );
});
