import { conflict, forbidden, validation } from '../kernel/errors.js';
import { hmacHex, newId, newSecret, safeEqual } from '../kernel/util.js';
import { EVENTS } from '../kernel/events.js';
import { requirePerm } from '../iam/rbac.js';

export const WEBHOOK_EVENTS = [
  EVENTS.ORDER_CREATED,
  EVENTS.ORDER_ACCEPTED,
  EVENTS.ORDER_READY,
  EVENTS.ORDER_DELIVERED,
  EVENTS.PAYMENT_SUCCEEDED,
  EVENTS.PAYMENT_FAILED,
  EVENTS.STOCK_LOW,
];
export const MAX_DELIVERY_ATTEMPTS = 6;
const backoff = (attempt) => Math.min(60_000 * 2 ** (attempt - 1), 6 * 3_600_000);

/** Reject URLs a server-side fetch must never call: non-HTTPS, credentials in the URL, loopback, private and metadata hosts. */
export function assertSafeWebhookUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw validation('Invalid webhook URL');
  }
  const host = u.hostname.toLowerCase();
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  const privateV4 =
    v4 &&
    (+v4[1] === 10 ||
      +v4[1] === 127 ||
      +v4[1] === 0 ||
      +v4[1] >= 224 ||
      (+v4[1] === 100 && +v4[2] >= 64 && +v4[2] <= 127) ||
      (+v4[1] === 169 && +v4[2] === 254) ||
      (+v4[1] === 172 && +v4[2] >= 16 && +v4[2] <= 31) ||
      (+v4[1] === 192 && +v4[2] === 168));
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    privateV4 ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host.startsWith('[') ||
    host === 'metadata.google.internal'
  )
    throw validation('Webhook URL must be a public HTTPS address');
  return u.toString();
}

/** `t=<unix seconds>,v1=<hmac-sha256 of "t.body">`; consumers should reject timestamps older than 5 minutes. */
export async function signWebhook(secret, body, nowMs) {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${await hmacHex(secret, `${t}.${body}`)}`;
}

/** Verify a signature header on the consumer side. */
export async function verifyWebhookSignature(secret, header, body, nowMs, toleranceSec = 300) {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? '');
  if (!m) return false;
  if (Math.abs(nowMs / 1000 - Number(m[1])) > toleranceSec) return false;
  return safeEqual(await hmacHex(secret, `${m[1]}.${body}`), m[2]);
}

/** Signed outbound webhooks with per-endpoint retries, backoff and a dead-letter state. */
export class Webhooks {
  /** @param {import('../kernel/repo.js').Repo} repo @param {import('../privacy/vault.js').Vault} vault @param {{ fetch?: typeof fetch, now?: () => number }} [o] */
  constructor(repo, vault, o = /** @type {any} */ ({})) {
    this.repo = repo;
    this.vault = vault;
    this.fetch = o.fetch ?? fetch;
    this.now = o.now ?? Date.now;
  }

  async createEndpoint(ctx, { url, events, outlets }) {
    requirePerm(ctx, 'api.manage');
    const safe = assertSafeWebhookUrl(url);
    if (!Array.isArray(events) || !events.length || !events.every((e) => WEBHOOK_EVENTS.includes(e)))
      throw validation('Unknown event type');
    const secret = `whsec_${newSecret(24)}`;
    const tx = this.repo.tx(ctx);
    const e = tx.insert(
      'webhook_endpoint',
      { url: safe, events, outlets: outlets ?? '*', secretEnc: await this.vault.encrypt(secret), status: 'active' },
      { id: newId('WHE'), audit: 'webhook.endpoint.create' },
    );
    await tx.commit();
    return { id: e.id, secret };
  }

  async disable(ctx, id) {
    requirePerm(ctx, 'api.manage');
    const e = await this.repo.require(ctx, 'webhook_endpoint', id);
    const tx = this.repo.tx(ctx);
    tx.update(e, { status: 'disabled' }, { audit: 'webhook.endpoint.disable' });
    await tx.commit();
  }

  /** Outbox handler: turn a domain event into one pending delivery per subscribed endpoint (idempotent per event). */
  async enqueue(ctx, e) {
    if (!WEBHOOK_EVENTS.includes(e.type)) return;
    for (const ep of await this.repo.listAll(ctx, 'webhook_endpoint', { where: { status: 'active' } })) {
      if (
        !ep.data.events.includes(e.type) ||
        (ep.data.outlets !== '*' && e.outletId && !ep.data.outlets.includes(e.outletId))
      )
        continue;
      const tx = this.repo.tx(ctx);
      tx.insert(
        'webhook_delivery',
        {
          endpointId: ep.id,
          eventId: e.id,
          type: e.type,
          payload: e.payload,
          outletId: e.outletId,
          createdAtMs: e.createdAt,
          status: 'pending',
          attempts: 0,
          nextAtMs: this.now(),
        },
        { id: newId('WHD'), unique: [['webhook-delivery', `${ep.id}:${e.id}`]] },
      );
      try {
        await tx.commit();
      } catch (err) {
        if (!(err.code === 'conflict' && err.details?.reason === 'duplicate')) throw err;
      }
    }
  }

  /** Attempt every due delivery for the tenant. 2xx = delivered; anything else retries with backoff, then goes dead. */
  async deliverDue(ctx) {
    const out = { delivered: 0, retried: 0, dead: 0 };
    for (const d of await this.repo.listAll(ctx, 'webhook_delivery', { where: { status: 'pending' } })) {
      if (d.data.nextAtMs > this.now()) continue;
      const ep = await this.repo.get(ctx, 'webhook_endpoint', d.data.endpointId);
      const tx = this.repo.tx(ctx);
      if (!ep || ep.data.status !== 'active') {
        tx.update(d, { status: 'dead', lastError: 'endpoint_disabled' });
        await tx.commit();
        out.dead++;
        continue;
      }
      const body = JSON.stringify({
        id: d.data.eventId,
        type: d.data.type,
        created: d.data.createdAtMs,
        tenant: ctx.tenantId,
        outletId: d.data.outletId,
        data: d.data.payload,
      });
      const attempts = d.data.attempts + 1;
      let status = 0;
      let error = null;
      try {
        const res = await this.fetch(ep.data.url, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            'x-og-event': d.data.type,
            'x-og-delivery': d.id,
            'x-og-signature': await signWebhook(await this.vault.decrypt(ep.data.secretEnc), body, this.now()),
          },
          body,
        });
        status = res.status;
        if (!res.ok) error = `http_${res.status}`;
      } catch {
        error = 'network_error';
      }
      if (!error) {
        tx.update(d, { status: 'delivered', attempts, responseCode: status, deliveredAtMs: this.now() });
        out.delivered++;
      } else if (attempts >= MAX_DELIVERY_ATTEMPTS) {
        tx.update(d, { status: 'dead', attempts, lastError: error, responseCode: status });
        out.dead++;
      } else {
        tx.update(d, { attempts, lastError: error, responseCode: status, nextAtMs: this.now() + backoff(attempts) });
        out.retried++;
      }
      await tx.commit();
    }
    return out;
  }

  async deadLetters(ctx) {
    requirePerm(ctx, 'api.manage');
    return (await this.repo.listAll(ctx, 'webhook_delivery', { where: { status: 'dead' } })).map((d) => ({
      id: d.id,
      endpointId: d.data.endpointId,
      type: d.data.type,
      attempts: d.data.attempts,
      lastError: d.data.lastError,
    }));
  }

  /** Put a dead delivery back in the queue after the receiver is fixed. */
  async replay(ctx, deliveryId) {
    requirePerm(ctx, 'api.manage');
    const d = await this.repo.require(ctx, 'webhook_delivery', deliveryId);
    if (d.data.status !== 'dead') throw conflict('Only dead deliveries can be replayed');
    const tx = this.repo.tx(ctx);
    tx.update(d, { status: 'pending', attempts: 0, nextAtMs: this.now() }, { audit: 'webhook.replay' });
    await tx.commit();
  }

  /** Sample signed request for a provider-console test or documentation (uses the endpoint's real secret). */
  async fixture(ctx, endpointId, type = EVENTS.ORDER_CREATED) {
    requirePerm(ctx, 'api.manage');
    const ep = await this.repo.require(ctx, 'webhook_endpoint', endpointId);
    if (!ep.data.events.includes(type)) throw forbidden('Endpoint is not subscribed to this event');
    const body = JSON.stringify({
      id: 'evt_fixture',
      type,
      created: this.now(),
      tenant: ctx.tenantId,
      data: { orderId: 'ORD-FIXTURE' },
    });
    return {
      body,
      headers: {
        'x-og-event': type,
        'x-og-signature': await signWebhook(await this.vault.decrypt(ep.data.secretEnc), body, this.now()),
      },
    };
  }
}
