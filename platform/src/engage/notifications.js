import { conflict, forbidden, validation } from '../kernel/errors.js';
import { parse, s, sanitizeText } from '../kernel/validate.js';
import { hmacHex, newId, safeEqual } from '../kernel/util.js';
import { EVENTS, systemCtx } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';
import { normalizePhone } from '../privacy/vault.js';

const templateSchema = s.obj({
  name: s.str({ min: 3, max: 60, re: /^[a-z0-9_]+$/ }),
  language: s.str({ min: 2, max: 5, re: /^[a-z]{2}(_[A-Z]{2})?$/ }),
  category: s.enum(['utility', 'marketing', 'authentication']),
  body: s.str({ min: 1, max: 1024 }),
});

/** WhatsApp Business (Meta Cloud API) adapter. Message and webhook shapes follow Meta's public documentation. */
export class WhatsAppCloudProvider {
  name = 'whatsapp_cloud';

  /** @param {{ phoneNumberId: string, wabaId: string, token: string, appSecret: string, verifyToken: string, fetch?: typeof fetch, baseUrl?: string }} c */
  constructor(c) {
    this.c = c;
  }

  async #post(path, body) {
    const res = await (this.c.fetch ?? fetch)(`${this.c.baseUrl ?? 'https://graph.facebook.com/v19.0'}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.c.token}` },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`whatsapp ${path} -> ${res.status}`);
    return /** @type {Promise<any>} */ (res.json());
  }

  async submitTemplate({ name, language, category, body }) {
    const r = await this.#post(`${this.c.wabaId}/message_templates`, {
      name,
      language,
      category: category.toUpperCase(),
      components: [{ type: 'BODY', text: body }],
    });
    return { providerTemplateId: r.id, status: 'submitted' };
  }

  async sendTemplate({ to, template, language, params }) {
    const r = await this.#post(`${this.c.phoneNumberId}/messages`, {
      messaging_product: 'whatsapp',
      to: to.replace('+', ''),
      type: 'template',
      template: {
        name: template,
        language: { code: language },
        components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
      },
    });
    return { messageId: r.messages?.[0]?.id };
  }

  /** GET challenge handshake used when registering the webhook in the Meta console. */
  verifyChallenge(query) {
    if (query['hub.mode'] === 'subscribe' && safeEqual(query['hub.verify_token'] ?? '', this.c.verifyToken))
      return query['hub.challenge'];
    throw forbidden('Invalid verify token');
  }

  async verifyWebhook({ rawBody, headers }) {
    const want = `sha256=${await hmacHex(this.c.appSecret, rawBody)}`;
    if (!safeEqual(want, headers['x-hub-signature-256'] ?? '')) throw forbidden('Invalid webhook signature');
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      throw validation('Malformed webhook JSON');
    }
    const events = [];
    for (const entry of payload.entry ?? [])
      for (const ch of entry.changes ?? []) {
        const v = ch.value ?? {};
        if (ch.field === 'message_template_status_update')
          events.push({
            type: 'template_status',
            name: v.message_template_name,
            status: String(v.event).toLowerCase() === 'approved' ? 'approved' : 'rejected',
          });
        for (const st of v.statuses ?? [])
          events.push({ type: 'status', messageId: st.id, status: st.status, error: st.errors?.[0]?.title });
        for (const m of v.messages ?? [])
          events.push({ type: 'inbound', from: `+${m.from}`, text: m.text?.body ?? '' });
      }
    return events;
  }
}

/** Sandbox provider: records messages in memory and auto-approves templates. */
export class SandboxWhatsApp {
  name = 'sandbox_whatsapp';

  constructor(c = { appSecret: 'wa_secret_test_only' }) {
    this.c = c;
    this.sent = [];
    this.submitted = [];
    this.fail = false;
  }

  async submitTemplate(t) {
    this.submitted.push(t);
    return { providerTemplateId: `sbx_${t.name}`, status: 'submitted' };
  }

  async sendTemplate(m) {
    if (this.fail) throw new Error('provider unavailable');
    this.sent.push(m);
    return { messageId: `wamid.${this.sent.length}` };
  }

  verifyChallenge(q) {
    return q['hub.challenge'];
  }

  async verifyWebhook({ rawBody, headers }) {
    if (!safeEqual(`sha256=${await hmacHex(this.c.appSecret, rawBody)}`, headers['x-hub-signature-256'] ?? ''))
      throw forbidden('Invalid webhook signature');
    return JSON.parse(rawBody).events;
  }

  async signed(events) {
    const rawBody = JSON.stringify({ events });
    return { rawBody, headers: { 'x-hub-signature-256': `sha256=${await hmacHex(this.c.appSecret, rawBody)}` } };
  }
}

const QUIET = { from: 21 * 60, to: 9 * 60 };
const MARKETING_WEEKLY_CAP = 2;
const WEEK = 7 * 86_400_000;
export const EVENT_TEMPLATES = {
  [EVENTS.ORDER_ACCEPTED]: 'order_confirmation',
  [EVENTS.ORDER_READY]: 'order_ready',
  [EVENTS.ORDER_DELIVERED]: 'order_delivered',
};

/** Approved-template WhatsApp messaging with consent, quiet hours, frequency caps and communication history. */
export class Notifications {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('./customers.js').Customers} customers @param {(tenantId: string) => Promise<any>} provider */
  constructor(repo, customers, now, provider) {
    this.repo = repo;
    this.customers = customers;
    this.now = now;
    this.provider = provider;
  }

  async saveTemplate(ctx, input) {
    requirePerm(ctx, 'notifications.manage');
    const d = parse(templateSchema, input);
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'wa_template',
      { ...d, status: 'draft', params: [...d.body.matchAll(/\{\{(\d+)\}\}/g)].length },
      { id: newId('TPL'), unique: [['wa-template', `${d.name}:${d.language}`]], audit: 'template.create' },
    );
    await tx.commit();
    return e;
  }

  /** Approval workflow: draft -> submitted (to Meta) -> approved | rejected (via webhook). Only approved templates send. */
  async submitTemplate(ctx, id) {
    requirePerm(ctx, 'notifications.manage');
    const t = await this.repo.require(ctx, 'wa_template', id);
    if (!['draft', 'rejected'].includes(t.data.status)) throw conflict(`Template is ${t.data.status}`);
    const r = await (await this.provider(ctx.tenantId)).submitTemplate(t.data);
    const tx = this.repo.tx(ctx);
    tx.update(t, { status: 'submitted', providerTemplateId: r.providerTemplateId }, { audit: 'template.submit' });
    await tx.commit();
  }

  async #template(ctx, name) {
    return (await this.repo.list(ctx, 'wa_template', { where: { name }, limit: 1 })).items[0] ?? null;
  }

  /**
   * Send an approved template to a customer. Never throws for policy blocks: the outcome is recorded on the
   * notification so history shows why a message did not go out.
   */
  async send(ctx, { customerId, template, params = [], orderId = null }) {
    const c = await this.repo.require(ctx, 'customer', customerId);
    const t = await this.#template(ctx, template);
    const base = {
      customerId,
      template,
      orderId,
      channel: 'whatsapp',
      purpose: t?.data.category === 'marketing' ? 'marketing' : 'transactional',
      phoneLast4: c.data.phoneLast4,
      params: params.map((p) => sanitizeText(p, 100)),
    };
    const record = async (status, extra = /** @type {any} */ ({})) => {
      const tx = this.repo.tx(ctx);
      const n = tx.insert('notification', { ...base, status, ...extra }, { id: newId('NTF') });
      await tx.commit();
      return n;
    };
    if (!t || t.data.status !== 'approved') return record('blocked', { reason: 'template_not_approved' });
    if (params.length !== t.data.params) return record('blocked', { reason: 'param_mismatch' });
    if (!this.customers.consented(c, 'whatsapp', base.purpose)) return record('blocked', { reason: 'no_consent' });
    if (base.purpose === 'marketing') {
      const local = new Date(ctx.now() + 330 * 60_000);
      const minute = local.getUTCHours() * 60 + local.getUTCMinutes();
      if (minute >= QUIET.from || minute < QUIET.to) return record('deferred', { reason: 'quiet_hours' });
      const recent = (
        await this.repo.listAll(ctx, 'notification', { where: { customerId, status: ['sent', 'delivered', 'read'] } })
      ).filter((n) => n.data.purpose === 'marketing' && ctx.now() - Date.parse(n.createdAt) < WEEK);
      if (recent.length >= MARKETING_WEEKLY_CAP) return record('blocked', { reason: 'frequency_cap' });
    }
    try {
      const phone = await this.customers.vault.decrypt(c.data.phoneEnc);
      const r = await (
        await this.provider(ctx.tenantId)
      ).sendTemplate({ to: phone, template, language: t.data.language, params: base.params });
      return await record('sent', { messageId: r.messageId });
    } catch {
      return record('failed', { reason: 'provider_error' });
    }
  }

  /** Retry messages deferred by quiet hours once the window opens. */
  async flushDeferred(ctx) {
    let n = 0;
    for (const d of await this.repo.listAll(ctx, 'notification', { where: { status: 'deferred' } })) {
      const tx = this.repo.tx(ctx);
      tx.update(d, { status: 'superseded' });
      await tx.commit();
      const r = await this.send(ctx, {
        customerId: d.data.customerId,
        template: d.data.template,
        params: d.data.params,
        orderId: d.data.orderId,
      });
      if (r.data.status === 'sent') n++;
    }
    return n;
  }

  /** Inbound provider webhook: delivery receipts, template approvals and STOP opt-outs. */
  async handleWebhook({ tenantId, rawBody, headers }) {
    const ctx = systemCtx(tenantId, this.now);
    const events = await (await this.provider(tenantId)).verifyWebhook({ rawBody, headers });
    let applied = 0;
    for (const ev of events) {
      if (ev.type === 'status') {
        const n = (await this.repo.listAll(ctx, 'notification', { where: { messageId: ev.messageId } }))[0];
        if (!n) continue;
        const order = ['sent', 'delivered', 'read'];
        if (ev.status !== 'failed' && order.indexOf(ev.status) <= order.indexOf(n.data.status)) continue; // out-of-order receipt
        const tx = this.repo.tx(ctx);
        tx.update(n, { status: ev.status, error: ev.error ?? null });
        await tx.commit();
        applied++;
      } else if (ev.type === 'template_status') {
        const t = await this.#template(ctx, ev.name);
        if (t && t.data.status === 'submitted') {
          const tx = this.repo.tx(ctx);
          tx.update(t, { status: ev.status }, { audit: `template.${ev.status}` });
          await tx.commit();
          applied++;
        }
      } else if (ev.type === 'inbound' && /^\s*(stop|unsubscribe|opt\s*out)\s*$/i.test(ev.text)) {
        try {
          const hash = await this.customers.vault.hash(normalizePhone(ev.from));
          const c = (await this.repo.list(ctx, 'customer', { where: { phoneHash: hash }, limit: 1 })).items[0];
          if (c) {
            await this.customers.recordConsent(ctx, c.id, {
              channel: 'whatsapp',
              purpose: 'marketing',
              granted: false,
              source: 'inbound_stop',
            });
            applied++;
          }
        } catch {
          // ignore invalid inbound phone numbers without aborting remaining webhook events
        }
      }
    }
    return { applied };
  }

  /** Event handler: order lifecycle notifications. */
  async onOrderEvent(ctx, e) {
    const template = EVENT_TEMPLATES[e.type];
    if (!template) return;
    const order = await this.repo.get(ctx, 'order', e.payload.orderId);
    if (!order?.data.customerId) return;
    const params =
      template === 'order_confirmation'
        ? [order.data.number, String(Math.floor(order.data.totals.payable / 100))]
        : [order.data.number];
    await this.send(ctx, { customerId: order.data.customerId, template, params, orderId: order.id });
  }

  async history(ctx, customerId) {
    requirePerm(ctx, 'crm.read');
    return (await this.repo.listAll(ctx, 'notification', { where: { customerId } })).map((n) => ({
      at: n.createdAt,
      template: n.data.template,
      status: n.data.status,
      reason: n.data.reason ?? null,
    }));
  }
}
