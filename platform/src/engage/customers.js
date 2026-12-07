import { conflict, notFound, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { newId } from '../kernel/util.js';
import { requirePerm } from '../iam/rbac.js';
import { normalizeEmail, normalizePhone } from '../privacy/vault.js';

export const SEGMENT_DEFAULTS = {
  newDays: 30,
  dormantDays: 60,
  vipSpend: 500_000,
  highValueAov: 80_000,
  birthdayWindowDays: 7,
};
const DAY = 86_400_000;
const CHANNELS = ['whatsapp', 'sms', 'email'];
const PURPOSES = ['transactional', 'marketing'];

const upsertSchema = s.obj({
  name: s.str({ min: 1, max: 80 }),
  phone: s.str({ min: 8, max: 20 }),
  email: s.opt(s.str({ max: 120, re: /^[^@\s]+@[^@\s]+\.[^@\s]+$/ })),
  birthday: s.opt(s.str({ re: /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/ })),
  diet: s.opt(s.enum(['veg', 'non-veg', 'egg'])),
  notes: s.opt(s.str({ max: 200 })),
});

/** Customer 360 with encrypted contact data, consent log, preferences, addresses and segments. */
export class Customers {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../privacy/vault.js').Vault} vault */
  constructor(repo, vault) {
    this.repo = repo;
    this.vault = vault;
  }

  /** Find by phone (central profile across outlets) or create. Marketing consent is never implied. */
  async upsert(ctx, input) {
    requirePerm(ctx, 'crm.write');
    const d = parse(upsertSchema, input);
    const phone = normalizePhone(d.phone);
    const phoneHash = await this.vault.hash(phone);
    const found = (await this.repo.list(ctx, 'customer', { where: { phoneHash }, limit: 1 })).items[0];
    const base = {
      name: d.name,
      prefs: { diet: d.diet ?? null, notes: sanitizeText(d.notes ?? '', 200) },
      birthday: d.birthday ?? null,
    };
    const tx = this.repo.tx(ctx);
    if (found) {
      const patch = {
        name: d.name,
        prefs: {
          ...found.data.prefs,
          ...(d.diet ? { diet: d.diet } : {}),
          ...(d.notes !== undefined ? { notes: base.prefs.notes } : {}),
        },
      };
      if (d.birthday) patch.birthday = d.birthday;
      if (d.email)
        Object.assign(patch, {
          emailEnc: await this.vault.encrypt(normalizeEmail(d.email)),
          emailHash: await this.vault.hash(normalizeEmail(d.email)),
        });
      const e = tx.update(found, patch, { audit: 'customer.update' });
      await tx.commit();
      return e;
    }
    const data = {
      ...base,
      phoneEnc: await this.vault.encrypt(phone),
      phoneHash,
      phoneLast4: phone.slice(-4),
      emailEnc: d.email ? await this.vault.encrypt(normalizeEmail(d.email)) : null,
      emailHash: d.email ? await this.vault.hash(normalizeEmail(d.email)) : null,
      addresses: [],
      consents: {},
      stats: { orders: 0, spend: 0, refunded: 0, firstOrderAt: null, lastOrderAt: null, visits: 0, byChannel: {} },
      tier: 'base',
      status: 'active',
      referralCode: newId('REF', 6),
    };
    const e = tx.insert('customer', data, {
      id: newId('CUS'),
      unique: [['customer-phone', phoneHash]],
      audit: 'customer.create',
    });
    await tx.commit();
    return e;
  }

  /** Record a consent decision in the append-only log and refresh the snapshot used for fast checks. */
  async recordConsent(ctx, customerId, { channel, purpose, granted, source }) {
    if (!CHANNELS.includes(channel) || !PURPOSES.includes(purpose) || typeof granted !== 'boolean' || !source)
      throw validation('Invalid consent record');
    const c = await this.repo.require(ctx, 'customer', customerId);
    const tx = this.repo.tx(ctx);
    tx.ledger('consent', {
      subject: customerId,
      data: { channel, purpose, granted, source: sanitizeText(source, 60), by: ctx.actor.id, ip: ctx.ip ?? null },
    });
    tx.update(c, (d) => ({ ...d, consents: { ...d.consents, [`${channel}:${purpose}`]: granted } }), {
      audit: granted ? 'consent.grant' : 'consent.revoke',
    });
    await tx.commit();
  }

  /** Transactional messages are allowed unless the customer opted out; marketing needs an explicit opt-in. */
  consented(customer, channel, purpose) {
    const v = customer.data.consents[`${channel}:${purpose}`];
    return purpose === 'transactional' ? v !== false : v === true;
  }

  async consentLog(ctx, customerId) {
    requirePerm(ctx, 'crm.read');
    return (await this.repo.ledgerRows(ctx, 'consent', { subject: customerId })).map((r) => ({ at: r.ts, ...r.data }));
  }

  async addAddress(ctx, customerId, { label, line, stateCode, lat, lng }) {
    requirePerm(ctx, 'crm.write');
    const c = await this.repo.require(ctx, 'customer', customerId);
    if (!label || !line || line.length > 250) throw validation('Invalid address');
    if (c.data.addresses.length >= 10) throw conflict('Address limit reached');
    const enc = await this.vault.encrypt(
      JSON.stringify({
        line: sanitizeText(line, 250),
        stateCode: stateCode ?? null,
        lat: lat ?? null,
        lng: lng ?? null,
      }),
    );
    const tx = this.repo.tx(ctx);
    tx.update(
      c,
      (d) => ({ ...d, addresses: [...d.addresses, { id: newId('ADR', 6), label: sanitizeText(label, 30), enc }] }),
      { audit: 'customer.address.add' },
    );
    await tx.commit();
  }

  /** Customer 360 view. Contact details are decrypted only for roles with CRM access. */
  async profile(ctx, customerId, cfg = SEGMENT_DEFAULTS) {
    requirePerm(ctx, 'crm.read');
    const c = await this.repo.get(ctx, 'customer', customerId);
    if (!c) throw notFound('Customer');
    const orders = (await this.repo.listAll(ctx, 'order', { where: { customerId } })).sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
    const st = c.data.stats;
    const points = await this.repo.ledgerBalance(ctx, 'loyalty', customerId);
    const wallet = await this.repo.ledgerBalance(ctx, 'wallet', customerId);
    const notifications = (await this.repo.listAll(ctx, 'notification', { where: { customerId } })).map((n) => ({
      at: n.createdAt,
      template: n.data.template,
      channel: n.data.channel,
      status: n.data.status,
      purpose: n.data.purpose,
    }));
    return {
      id: c.id,
      name: c.data.name,
      phone: await this.vault.decrypt(c.data.phoneEnc),
      email: c.data.emailEnc ? await this.vault.decrypt(c.data.emailEnc) : null,
      birthday: c.data.birthday,
      preferences: c.data.prefs,
      addresses: await Promise.all(
        c.data.addresses.map(async (a) => ({
          id: a.id,
          label: a.label,
          ...JSON.parse(await this.vault.decrypt(a.enc)),
        })),
      ),
      consents: c.data.consents,
      tier: c.data.tier,
      points: points.qty,
      walletBalance: wallet.amount,
      orders: st.orders,
      visits: st.visits,
      spend: st.spend,
      aov: st.orders ? Math.floor(st.spend / st.orders) : 0,
      ltv: st.spend - st.refunded,
      lastOrderAt: st.lastOrderAt,
      firstOrderAt: st.firstOrderAt,
      segments: segmentsOf(c, ctx.now(), cfg),
      recentOrders: orders.slice(0, 10).map((o) => ({
        id: o.id,
        number: o.data.number,
        status: o.data.status,
        total: o.data.totals.payable,
        at: o.createdAt,
      })),
      communications: notifications,
    };
  }

  /** Update lifetime statistics when an order completes. Safe to replay. */
  async onOrderCompleted(ctx, e) {
    const { customerId, total, channel } = e.payload;
    if (!customerId) return;
    const c = await this.repo.get(ctx, 'customer', customerId);
    if (!c) return;
    const tx = this.repo.tx(ctx);
    tx.raw({
      sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
      params: [ctx.tenantId, 'crm-stats', e.payload.orderId, customerId],
    });
    const now = new Date(ctx.now()).toISOString();
    tx.update(c, (d) => ({
      ...d,
      stats: {
        ...d.stats,
        orders: d.stats.orders + 1,
        spend: d.stats.spend + total,
        firstOrderAt: d.stats.firstOrderAt ?? now,
        lastOrderAt: now,
        visits: d.stats.visits + (channel === 'dine' || channel === 'qr' ? 1 : 0),
        byChannel: { ...d.stats.byChannel, [channel]: (d.stats.byChannel[channel] ?? 0) + 1 },
      },
    }));
    try {
      await tx.commit();
    } catch (err) {
      if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
    }
  }

  async onRefund(ctx, e) {
    const order = await this.repo.get(ctx, 'order', e.payload.orderId);
    if (!order?.data.customerId) return;
    const c = await this.repo.get(ctx, 'customer', order.data.customerId);
    if (!c) return;
    const tx = this.repo.tx(ctx);
    tx.raw({
      sql: 'INSERT INTO unique_keys (tenant_id, scope, key, ref) VALUES (?, ?, ?, ?)',
      params: [ctx.tenantId, 'crm-refund', e.payload.refundId, c.id],
    });
    tx.update(c, (d) => ({ ...d, stats: { ...d.stats, refunded: d.stats.refunded + e.payload.amount } }));
    try {
      await tx.commit();
    } catch (err) {
      if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
    }
  }

  /** All customers carrying a segment tag. */
  async segment(ctx, tag, cfg = SEGMENT_DEFAULTS) {
    requirePerm(ctx, 'crm.read');
    const all = await this.repo.listAll(ctx, 'customer', {});
    return all.filter((c) => segmentsOf(c, ctx.now(), cfg).includes(tag)).map((c) => c.id);
  }
}

/** Segment tags for a customer: new, repeat, vip, dormant, birthday, high_value. */
export function segmentsOf(customer, now, cfg = SEGMENT_DEFAULTS) {
  const st = customer.data.stats;
  const tags = [];
  const last = st.lastOrderAt ? Date.parse(st.lastOrderAt) : null;
  const first = st.firstOrderAt ? Date.parse(st.firstOrderAt) : Date.parse(customer.createdAt);
  if (st.orders <= 1 && now - first <= cfg.newDays * DAY) tags.push('new');
  if (st.orders >= 2 && last !== null && now - last <= cfg.dormantDays * DAY) tags.push('repeat');
  if (last !== null && now - last > cfg.dormantDays * DAY) tags.push('dormant');
  if (st.spend >= cfg.vipSpend) tags.push('vip');
  if (st.orders > 0 && st.spend / st.orders >= cfg.highValueAov) tags.push('high_value');
  if (customer.data.birthday) {
    const d = new Date(now);
    const [m, day] = customer.data.birthday.split('-').map(Number);
    let next = Date.UTC(d.getUTCFullYear(), m - 1, day);
    if (next < Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
      next = Date.UTC(d.getUTCFullYear() + 1, m - 1, day);
    if (next - now <= cfg.birthdayWindowDays * DAY) tags.push('birthday');
  }
  return tags;
}
