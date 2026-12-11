import { forbidden, validation } from '../kernel/errors.js';
import { parseDecimal } from '../kernel/money.js';
import { hmacHex, safeEqual, sha256Hex } from '../kernel/util.js';

/**
 * Payment provider adapters. Each exposes the same contract so the Payments service never touches
 * provider specifics:
 *   createCharge({ payment, tenantId, returnUrl }) -> { providerRef, checkout }
 *   verifyWebhook({ rawBody, headers, now }) -> { eventId, type, providerRef, amount, refundRef? }   (throws if the signature is bad)
 *   refund({ providerRef, amount, refundId }) -> { refundRef, status }
 *   fetchStatus(providerRef) -> { status, amount }
 * Normalised event types: payment.succeeded | payment.failed | refund.processed | refund.failed.
 *
 * Request/response shapes follow each provider's public documentation. Live credentials are not part of this
 * repository: use the SandboxProvider locally and verify the live adapters in each provider's test mode.
 */

const b64 = (u8) => btoa(String.fromCharCode(...u8));
async function hmacB64(secret, text) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text))));
}
const header = (headers, name) => headers[name] ?? headers[name.toLowerCase()] ?? '';
const parseJson = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    throw validation('Webhook body is not valid JSON');
  }
};

export class RazorpayProvider {
  name = 'razorpay';

  /** @param {{ keyId: string, keySecret: string, webhookSecret: string, fetch?: typeof fetch, baseUrl?: string }} c */
  constructor(c) {
    this.c = c;
  }

  async #call(path, body) {
    const res = await (this.c.fetch ?? fetch)(`${this.c.baseUrl ?? 'https://api.razorpay.com'}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Basic ${btoa(`${this.c.keyId}:${this.c.keySecret}`)}`,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`razorpay ${path} -> ${res.status}`);
    return /** @type {Promise<any>} */ (res.json());
  }

  async createCharge({ payment, tenantId }) {
    const o = await this.#call('/v1/orders', {
      amount: payment.amount,
      currency: payment.currency ?? 'INR',
      receipt: payment.id,
      notes: { tenantId, paymentId: payment.id },
    });
    return {
      providerRef: o.id,
      checkout: { provider: 'razorpay', keyId: this.c.keyId, orderId: o.id, amount: payment.amount },
    };
  }

  async verifyWebhook({ rawBody, headers }) {
    const want = await hmacHex(this.c.webhookSecret, rawBody);
    if (!safeEqual(want, header(headers, 'x-razorpay-signature'))) throw forbidden('Invalid webhook signature');
    const e = parseJson(rawBody);
    const p = e.payload?.payment?.entity ?? {};
    const r = e.payload?.refund?.entity ?? {};
    const map = {
      'payment.captured': 'payment.succeeded',
      'payment.failed': 'payment.failed',
      'refund.processed': 'refund.processed',
      'refund.failed': 'refund.failed',
    };
    const type = map[e.event];
    const eventId = header(headers, 'x-razorpay-event-id') || `${p.id ?? r.id ?? p.order_id ?? ''}:${e.event}`;
    if (!type) return { eventId, type: 'ignored', providerRef: '', amount: 0 };
    return type.startsWith('refund')
      ? {
          eventId,
          type,
          providerRef: p.order_id ?? '',
          paymentRef: r.payment_id,
          refundRef: r.id,
          amount: r.amount,
        }
      : { eventId, type, providerRef: p.order_id, paymentRef: p.id, amount: p.amount };
  }

  async refund({ providerRef, paymentRef, amount, refundId }) {
    const r = await this.#call(`/v1/payments/${paymentRef ?? providerRef}/refund`, { amount, notes: { refundId } });
    return { refundRef: r.id, status: r.status === 'processed' ? 'completed' : 'pending' };
  }

  async fetchStatus() {
    throw new Error('Use webhooks; polling requires the provider order lookup call');
  }
}

export class CashfreeProvider {
  name = 'cashfree';

  /** @param {{ appId: string, secret: string, webhookSecret?: string, fetch?: typeof fetch, baseUrl?: string, toleranceMs?: number }} c */
  constructor(c) {
    this.c = c;
  }

  async #call(method, path, body) {
    const res = await (this.c.fetch ?? fetch)(`${this.c.baseUrl ?? 'https://api.cashfree.com/pg'}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-api-version': '2023-08-01',
        'x-client-id': this.c.appId,
        'x-client-secret': this.c.secret,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`cashfree ${path} -> ${res.status}`);
    return /** @type {Promise<any>} */ (res.json());
  }

  async createCharge({ payment, tenantId, returnUrl }) {
    const rupees = `${Math.floor(payment.amount / 100)}.${String(payment.amount % 100).padStart(2, '0')}`;
    const o = await this.#call('POST', '/orders', {
      order_id: payment.id,
      order_amount: Number(rupees),
      order_currency: 'INR',
      customer_details: { customer_id: payment.customerRef ?? 'guest', customer_phone: payment.phone ?? '9999999999' },
      order_meta: { return_url: returnUrl },
      order_note: tenantId,
    });
    return { providerRef: payment.id, checkout: { provider: 'cashfree', paymentSessionId: o.payment_session_id } };
  }

  async verifyWebhook({ rawBody, headers, now = Date.now() }) {
    const ts = header(headers, 'x-webhook-timestamp');
    const want = await hmacB64(this.c.webhookSecret ?? this.c.secret, ts + rawBody);
    if (!safeEqual(want, header(headers, 'x-webhook-signature'))) throw forbidden('Invalid webhook signature');
    const tsNum = Number(ts);
    const tsMs = tsNum > 0 && tsNum < 1e12 ? tsNum * 1000 : tsNum;
    if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > (this.c.toleranceMs ?? 300_000))
      throw forbidden('Webhook timestamp outside tolerance');
    const e = parseJson(rawBody);
    const d = e.data ?? {};
    const eventId = `${d.payment?.cf_payment_id ?? d.refund?.cf_refund_id ?? d.order?.order_id}:${e.type}`;
    const map = {
      PAYMENT_SUCCESS_WEBHOOK: 'payment.succeeded',
      PAYMENT_FAILED_WEBHOOK: 'payment.failed',
      REFUND_STATUS_WEBHOOK: d.refund?.refund_status === 'SUCCESS' ? 'refund.processed' : 'refund.failed',
    };
    const type = map[e.type];
    if (!type) return { eventId, type: 'ignored', providerRef: '', amount: 0 };
    if (type.startsWith('refund')) {
      if (!d.refund?.order_id || !d.refund?.refund_id) throw validation('Malformed Cashfree refund webhook');
      return {
        eventId,
        type,
        providerRef: d.refund.order_id,
        refundRef: d.refund.refund_id,
        amount: parseDecimal(String(d.refund.refund_amount)),
      };
    }
    if (!d.order?.order_id || d.payment?.payment_amount === undefined)
      throw validation('Malformed Cashfree payment webhook');
    return {
      eventId,
      type,
      providerRef: d.order.order_id,
      paymentRef: d.payment.cf_payment_id ? String(d.payment.cf_payment_id) : undefined,
      amount: parseDecimal(String(d.payment.payment_amount)),
    };
  }

  async refund({ providerRef, amount, refundId }) {
    const r = await this.#call('POST', `/orders/${providerRef}/refunds`, {
      refund_amount: Number(`${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, '0')}`),
      refund_id: refundId,
    });
    return { refundRef: r.refund_id ?? refundId, status: r.refund_status === 'SUCCESS' ? 'completed' : 'pending' };
  }

  async fetchStatus(providerRef) {
    const list = await this.#call('GET', `/orders/${providerRef}/payments`);
    const ok = list.find?.((p) => p.payment_status === 'SUCCESS');
    return ok
      ? { status: 'succeeded', amount: parseDecimal(String(ok.payment_amount)) }
      : { status: 'pending', amount: 0 };
  }
}

export class PhonePeProvider {
  name = 'phonepe';

  /** @param {{ merchantId: string, saltKey: string, saltIndex: string, fetch?: typeof fetch, baseUrl?: string }} c */
  constructor(c) {
    this.c = c;
  }

  async #xverify(b64Body, path) {
    return `${await sha256Hex(b64Body + path + this.c.saltKey)}###${this.c.saltIndex}`;
  }

  async createCharge({ payment, returnUrl, callbackUrl }) {
    const body = btoa(
      JSON.stringify({
        merchantId: this.c.merchantId,
        merchantTransactionId: payment.id,
        amount: payment.amount,
        redirectUrl: returnUrl,
        redirectMode: 'REDIRECT',
        callbackUrl,
        paymentInstrument: { type: 'PAY_PAGE' },
      }),
    );
    const res = await (this.c.fetch ?? fetch)(`${this.c.baseUrl ?? 'https://api.phonepe.com/apis/hermes'}/pg/v1/pay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-VERIFY': await this.#xverify(body, '/pg/v1/pay') },
      body: JSON.stringify({ request: body }),
    });
    if (!res.ok) throw new Error(`phonepe pay -> ${res.status}`);
    const j = /** @type {any} */ (/** @type {any} */ (await res.json()));
    return {
      providerRef: payment.id,
      checkout: { provider: 'phonepe', redirectUrl: j.data?.instrumentResponse?.redirectInfo?.url },
    };
  }

  async verifyWebhook({ rawBody, headers }) {
    const outer = parseJson(rawBody);
    const want = `${await sha256Hex(outer.response + this.c.saltKey)}###${this.c.saltIndex}`;
    if (!safeEqual(want, header(headers, 'x-verify'))) throw forbidden('Invalid webhook signature');
    let decoded;
    try {
      decoded = atob(String(outer.response ?? ''));
    } catch {
      throw validation('Malformed PhonePe webhook payload');
    }
    const e = parseJson(decoded);
    const d = e.data ?? {};
    const eventId = `${d.transactionId ?? d.merchantTransactionId}:${e.code}`;
    if (e.code === 'PAYMENT_SUCCESS')
      return { eventId, type: 'payment.succeeded', providerRef: d.merchantTransactionId, amount: d.amount };
    if (e.code === 'PAYMENT_ERROR' || e.code === 'PAYMENT_DECLINED')
      return { eventId, type: 'payment.failed', providerRef: d.merchantTransactionId, amount: d.amount ?? 0 };
    return { eventId, type: 'ignored', providerRef: '', amount: 0 };
  }

  async refund({ providerRef, amount, refundId }) {
    const body = btoa(
      JSON.stringify({
        merchantId: this.c.merchantId,
        merchantUserId: 'refund',
        originalTransactionId: providerRef,
        merchantTransactionId: refundId,
        amount,
      }),
    );
    const res = await (this.c.fetch ?? fetch)(
      `${this.c.baseUrl ?? 'https://api.phonepe.com/apis/hermes'}/pg/v1/refund`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-VERIFY': await this.#xverify(body, '/pg/v1/refund') },
        body: JSON.stringify({ request: body }),
      },
    );
    if (!res.ok) throw new Error(`phonepe refund -> ${res.status}`);
    return { refundRef: refundId, status: 'pending' };
  }

  async fetchStatus() {
    return { status: 'pending', amount: 0 };
  }
}

/** Deterministic sandbox provider for local development and tests; signs webhooks with HMAC-SHA256. */
export class SandboxProvider {
  name = 'sandbox';

  /** @param {{ webhookSecret: string }} c */
  constructor(c) {
    this.c = c;
    this.charges = new Map();
    this.refunds = [];
  }

  async createCharge({ payment }) {
    const providerRef = `sbx_${payment.id}`;
    this.charges.set(providerRef, { amount: payment.amount, status: 'pending' });
    return { providerRef, checkout: { provider: 'sandbox', url: `https://sandbox.invalid/pay/${providerRef}` } };
  }

  async verifyWebhook({ rawBody, headers }) {
    if (!safeEqual(await hmacHex(this.c.webhookSecret, rawBody), header(headers, 'x-og-signature')))
      throw forbidden('Invalid webhook signature');
    const e = parseJson(rawBody);
    return { eventId: e.id, type: e.type, providerRef: e.providerRef, amount: e.amount, refundRef: e.refundRef };
  }

  async refund({ amount, refundId, providerRef }) {
    this.refunds.push({ providerRef, amount, refundId });
    return { refundRef: `sbxr_${refundId}`, status: 'pending' };
  }

  async fetchStatus(providerRef) {
    const c = this.charges.get(providerRef);
    return c ? { status: c.status, amount: c.amount } : { status: 'pending', amount: 0 };
  }

  /** Build a signed webhook request (replay fixtures use the same helper). */
  async signedEvent(event) {
    const rawBody = JSON.stringify(event);
    return { rawBody, headers: { 'x-og-signature': await hmacHex(this.c.webhookSecret, rawBody) } };
  }
}

/** @param {string} name @param {Record<string, any>} creds */
export function createProvider(name, creds) {
  switch (name) {
    case 'razorpay':
      return new RazorpayProvider(/** @type {any} */ (creds));
    case 'cashfree':
      return new CashfreeProvider(/** @type {any} */ (creds));
    case 'phonepe':
      return new PhonePeProvider(/** @type {any} */ (creds));
    case 'sandbox':
      return new SandboxProvider(/** @type {any} */ (creds));
    default:
      throw validation(`Unknown payment provider ${name}`);
  }
}
