import { AppError, notFound, toAppError, unauthorized, validation } from '../kernel/errors.js';
import { idempotent } from '../kernel/idempotency.js';
import { newId } from '../kernel/util.js';
import { clientIp, securityEvent } from '../kernel/security.js';
import { requirePerm } from '../iam/rbac.js';
import { pageParams, parse, s } from '../kernel/validate.js';
import * as dto from './dto.js';

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'cache-control': 'no-store',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-resource-policy': 'same-site',
  'x-api-version': '1',
};
const MAX_BODY = 262_144;
const DATE = s.str({ re: /^\d{4}-\d{2}-\d{2}$/ });

const json = (status, body, extra = /** @type {any} */ ({})) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...extra },
  });

/** @typedef {{ method: string, re: RegExp, auth: 'session' | 'any' | 'none', limit?: number, mfaSetup?: boolean, handler: (c: any) => Promise<Response | unknown> }} Route */

/**
 * Public, versioned REST API (`/v1`). Authentication is a bearer session token or an API key in a header (never a
 * cookie, so CSRF does not apply). Every request is rate limited, validated, size-limited and logged with a request id.
 *
 * @param {ReturnType<typeof import('../platform.js').createPlatform>} p
 * @param {{ allowedOrigins?: string[], logger?: (line: Record<string, unknown>) => void, onSecurity?: (line: Record<string, unknown>) => void, trustedIpSecret?: string, onError?: (e: any, info: Record<string, unknown>) => void, userPerMinute?: number, anonPerMinute?: number }} [cfg]
 */
export function createApi(p, cfg = /** @type {any} */ ({})) {
  const log = cfg.logger ?? (() => undefined);
  const origins = new Set(cfg.allowedOrigins ?? []);

  const idemKey = (req) => {
    const k = req.headers.get('idempotency-key');
    if (!k) throw validation('Idempotency-Key header is required');
    return k;
  };
  const query = (url, ...names) => Object.fromEntries(names.map((n) => [n, url.searchParams.get(n) ?? undefined]));

  /** @type {Route[]} */
  const routes = [
    {
      method: 'GET',
      re: /^\/v1\/health$/,
      auth: 'none',
      handler: async () => ({ status: 'ok', time: new Date(p.now()).toISOString() }),
    },
    {
      method: 'GET',
      re: /^\/v1\/ready$/,
      auth: 'none',
      handler: async () => {
        // In production, schema is applied by `wrangler d1 migrations apply` (its own tracking table), not the
        // kernel migrate() runner used by tests; check a core table instead of schema_migrations.
        const m = await p.db.first(
          "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'entities'",
        );
        return { status: m.n ? 'ready' : 'not_migrated', tablesReady: m.n };
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/auth\/session$/,
      auth: 'none',
      handler: async ({ body, ip, req }) => {
        const b = parse(
          s.obj({
            tenantId: s.str({ min: 1, max: 40, re: /^[A-Za-z0-9_-]+$/ }),
            idToken: s.str({ min: 10, max: 4096 }),
            deviceId: s.opt(s.str({ max: 64 })),
            deviceSig: s.opt(s.str({ max: 128 })),
            mfaCode: s.opt(s.str({ re: /^\d{6}$/ })),
          }),
          body,
        );
        return p.auth.login(b.tenantId, b.idToken, {
          deviceId: b.deviceId,
          deviceSig: b.deviceSig,
          mfaCode: b.mfaCode,
          ip,
          userAgent: req.headers.get('user-agent') ?? '',
        });
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/auth\/mfa\/enrol$/,
      auth: 'session',
      mfaSetup: true,
      handler: async ({ ctx }) => p.auth.enrolMfa(ctx),
    },
    {
      method: 'POST',
      re: /^\/v1\/auth\/mfa\/activate$/,
      auth: 'session',
      mfaSetup: true,
      handler: async ({ ctx, token, body }) => {
        const b = parse(s.obj({ code: s.str({ re: /^\d{6}$/ }) }), body);
        await p.auth.activateMfa(ctx, token.split('.')[1], b.code);
        return { mfa: true };
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/auth\/mfa\/verify$/,
      auth: 'session',
      mfaSetup: true,
      handler: async ({ ctx, token, body }) => {
        const b = parse(s.obj({ code: s.str({ re: /^\d{6}$/ }) }), body);
        await p.auth.verifyMfa(ctx, token.split('.')[1], b.code);
        return { mfa: true };
      },
    },
    {
      method: 'DELETE',
      re: /^\/v1\/auth\/session$/,
      auth: 'session',
      mfaSetup: true,
      handler: async ({ ctx, token }) => {
        await p.auth.revoke(ctx, token.split('.')[1]);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/me$/,
      auth: 'any',
      handler: async ({ ctx }) => ({
        id: ctx.actor.id,
        role: ctx.actor.role,
        outlets: ctx.actor.outlets,
        permissions: [...ctx.actor.perms],
        mfa: ctx.actor.mfa ?? false,
      }),
    },
    {
      method: 'GET',
      re: /^\/v1\/config$/,
      auth: 'any',
      handler: async ({ ctx, url }) => {
        const outletId = url.searchParams.get('outletId') ?? undefined;
        if (outletId) await p.repo.require(ctx, 'outlet', outletId);
        return p.control.remoteConfig(ctx.tenantId, outletId);
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/announcements$/,
      auth: 'any',
      handler: async ({ ctx }) => ({ items: await p.announcements.forTenant(ctx.tenantId) }),
    },
    {
      method: 'GET',
      re: /^\/v1\/support-access$/,
      auth: 'session',
      handler: async ({ ctx }) => {
        requirePerm(ctx, 'staff.manage');
        return { items: await p.support.tenantLog(ctx.tenantId) };
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/outlets$/,
      auth: 'any',
      handler: async ({ ctx }) => ({
        items: (await p.repo.listAll(ctx, 'outlet', { where: { status: 'active' } }))
          .filter((o) => ctx.actor.outlets === '*' || ctx.actor.outlets.includes(o.id))
          .map((o) => ({ id: o.id, name: o.data.name, code: o.data.code })),
      }),
    },
    {
      method: 'POST',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/shifts$/,
      auth: 'any',
      handler: async ({ ctx, params }) => {
        const open = await p.shifts.requireOpen(ctx, params.outletId).catch(() => null);
        const shift = open ?? (await p.shifts.open(ctx, params.outletId));
        return { id: shift.id, status: shift.data.status };
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/menu$/,
      auth: 'any',
      handler: async ({ ctx, params }) => {
        requirePerm(ctx, 'menu.read', params.outletId);
        return {
          items: (await p.catalog.menuFor(ctx, params.outletId)).map(dto.menuItem),
        };
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/orders$/,
      auth: 'any',
      handler: async ({ ctx, params, url }) => {
        const q = query(url, 'status', 'limit', 'cursor');
        const where = q.status
          ? {
              status: parse(
                s.enum([
                  'open',
                  'held',
                  'placed',
                  'preparing',
                  'ready',
                  'served',
                  'out_for_delivery',
                  'completed',
                  'cancelled',
                  'pending_payment',
                ]),
                q.status,
              ),
            }
          : {};
        return dto.page(await p.orders.list(ctx, params.outletId, where, pageParams(q)), dto.order);
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/orders$/,
      auth: 'any',
      handler: async ({ ctx, params, body, req }) => {
        const r = await idempotent(
          p.db,
          ctx,
          'api.order.create',
          idemKey(req),
          { outletId: params.outletId, body },
          async () => dto.order(await p.orders.create(ctx, params.outletId, body)),
        );
        return json(r.replayed ? 200 : 201, r.result, { 'idempotent-replayed': String(r.replayed) });
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/orders\/(?<id>ORD-[A-Z0-9]{6,10})$/,
      auth: 'any',
      handler: async ({ ctx, params }) => dto.order(await p.orders.get(ctx, params.id)),
    },
    {
      method: 'POST',
      re: /^\/v1\/orders\/(?<id>ORD-[A-Z0-9]{6,10})\/payments$/,
      auth: 'any',
      handler: async ({ ctx, params, body, req }) => {
        const r = await p.payments.pay(ctx, params.id, body, idemKey(req));
        return json(r.replayed ? 200 : 201, r.result, { 'idempotent-replayed': String(r.replayed) });
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/orders\/(?<id>ORD-[A-Z0-9]{6,10})\/invoices$/,
      auth: 'any',
      handler: async ({ ctx, params }) => ({ items: (await p.invoices.forOrder(ctx, params.id)).map(dto.invoice) }),
    },
    {
      method: 'POST',
      re: /^\/v1\/orders\/(?<id>ORD-[A-Z0-9]{6,10})\/transition$/,
      auth: 'any',
      handler: async ({ ctx, params, body }) =>
        dto.order(
          await p.orders.transition(
            ctx,
            params.id,
            parse(s.enum(['preparing', 'ready', 'served', 'out_for_delivery', 'completed', 'cancelled']), body?.to),
          ),
        ),
    },
    {
      method: 'GET',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/kitchen$/,
      auth: 'any',
      handler: async ({ ctx, params, url }) => ({
        items: await p.kitchen.board(ctx, params.outletId, { station: url.searchParams.get('station') ?? undefined }),
      }),
    },
    {
      method: 'POST',
      re: /^\/v1\/kots\/(?<id>KOT-[A-Z0-9]{6,10})\/status$/,
      auth: 'any',
      handler: async ({ ctx, params, body }) => {
        const k = await p.kitchen.setStatus(ctx, params.id, parse(s.str({ max: 20 }), body?.status));
        return { id: k.id, status: k.data.status };
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/outlets\/(?<outletId>[A-Za-z0-9-]+)\/reports\/sales$/,
      auth: 'any',
      handler: async ({ ctx, params, url }) => {
        const q = parse(s.obj({ from: DATE, to: DATE }), query(url, 'from', 'to'));
        return p.analytics.sales(ctx, { outletId: params.outletId, ...q });
      },
    },
    {
      method: 'GET',
      re: /^\/v1\/exports\/tally$/,
      auth: 'any',
      handler: async ({ ctx, url }) => {
        const q = parse(
          s.obj({ outletId: s.str({ max: 40 }), from: DATE, to: DATE }),
          query(url, 'outletId', 'from', 'to'),
        );
        return new Response(await p.accounting.tallyXml(ctx, q.outletId, q.from, q.to, { company: undefined }), {
          headers: {
            'content-type': 'application/xml; charset=utf-8',
            'content-disposition': 'attachment; filename="tally-vouchers.xml"',
          },
        });
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/sync\/(?<outletId>[A-Za-z0-9-]+)$/,
      auth: 'any',
      handler: async ({ ctx, params, body }) => ({
        results: await p.sync.apply(ctx, params.outletId, parse(s.str({ max: 64 }), body?.deviceId), body?.ops),
      }),
    },
    {
      method: 'POST',
      re: /^\/v1\/ai\/query$/,
      auth: 'session',
      handler: async ({ ctx, body }) =>
        p.assistant.ask(
          ctx,
          parse(s.obj({ question: s.str({ min: 3, max: 500 }), outletId: s.opt(s.str({ max: 40 })) }), body),
        ),
    },
    {
      method: 'POST',
      re: /^\/v1\/ai\/proposals$/,
      auth: 'session',
      handler: async ({ ctx, body }) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw validation('Proposal object is required');
        return json(201, await p.assistant.propose(ctx, body));
      },
    },
    {
      method: 'POST',
      re: /^\/v1\/ai\/proposals\/(?<id>AIA-[A-Z0-9]+)\/approve$/,
      auth: 'session',
      handler: async ({ ctx, params, body }) => p.assistant.approve(ctx, params.id, { confirm: body?.confirm }),
    },
    {
      method: 'POST',
      re: /^\/v1\/privacy\/customers\/(?<id>CUS-[A-Z0-9]+)\/export$/,
      auth: 'session',
      handler: async ({ ctx, params }) => p.privacy.export(ctx, params.id),
    },
    {
      method: 'POST',
      re: /^\/v1\/webhooks\/payments\/(?<provider>[a-z_]+)\/(?<tenantId>[A-Za-z0-9_-]+)$/,
      auth: 'none',
      limit: 600,
      handler: async ({ params, rawBody, req }) =>
        p.payments.handleWebhook({
          tenantId: params.tenantId,
          provider: params.provider,
          rawBody,
          headers: Object.fromEntries(req.headers),
        }),
    },
    {
      method: 'POST',
      re: /^\/v1\/webhooks\/whatsapp\/(?<tenantId>[A-Za-z0-9_-]+)$/,
      auth: 'none',
      limit: 600,
      handler: async ({ params, rawBody, req }) =>
        p.notifications.handleWebhook({ tenantId: params.tenantId, rawBody, headers: Object.fromEntries(req.headers) }),
    },
    {
      method: 'GET',
      re: /^\/v1\/webhooks\/whatsapp\/(?<tenantId>[A-Za-z0-9_-]+)$/,
      auth: 'none',
      limit: 600,
      handler: async ({ params, url }) => {
        const provider = await p.notifications.provider(params.tenantId);
        return new Response(String(provider.verifyChallenge(Object.fromEntries(url.searchParams))), {
          headers: { 'content-type': 'text/plain' },
        });
      },
    },
  ];

  /** @param {Request} req @param {any} [execCtx] */
  return async function handle(req, execCtx) {
    const started = Date.now();
    const requestId =
      req.headers
        .get('x-request-id')
        ?.slice(0, 64)
        .replace(/[^\w-]/g, '') || newId('REQ');
    const url = new URL(req.url);
    const origin = req.headers.get('origin');
    const info = { requestId, method: req.method, path: url.pathname.replace(/[A-Z]{2,4}-[A-Z0-9]{6,16}/g, ':id') };
    let ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
    const headers = { ...SECURITY_HEADERS, 'x-request-id': requestId };
    if (origin && origins.has(origin))
      Object.assign(headers, { 'access-control-allow-origin': origin, vary: 'Origin' });
    const done = (res, extra = /** @type {any} */ ({})) => {
      for (const [k, v] of Object.entries({ ...headers, ...extra })) if (!res.headers.has(k)) res.headers.set(k, v);
      log({ ...info, status: res.status, ms: Date.now() - started });
      return res;
    };
    try {
      if (req.method === 'OPTIONS') {
        const ok = origin && origins.has(origin);
        return done(
          new Response(null, {
            status: ok ? 204 : 403,
            headers: ok
              ? {
                  'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
                  'access-control-allow-headers': 'authorization,content-type,idempotency-key,x-api-key,x-request-id',
                  'access-control-max-age': '600',
                }
              : {},
          }),
        );
      }
      if (!url.pathname.startsWith('/v1/')) throw notFound('Route');
      const route = routes.find((r) => r.method === req.method && r.re.test(url.pathname));
      if (!route) {
        if (routes.some((r) => r.re.test(url.pathname)))
          throw new AppError('method_not_allowed', 405, 'Method not allowed');
        throw notFound('Route');
      }
      ip = await clientIp(req, cfg.trustedIpSecret);
      let ctx = null;
      let token = '';
      let bucket = `ip:${ip}`;
      let limit = route.limit ?? cfg.anonPerMinute ?? 60;
      if (route.auth !== 'none') {
        const bearer = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
        const apiKey = req.headers.get('x-api-key');
        if (bearer) {
          token = bearer;
          ctx = await p.auth.authenticate(bearer, { ip, allowPending: route.mfaSetup === true });
        } else if (apiKey && route.auth === 'any') {
          const k = await p.apiKeys.authenticate(apiKey);
          ctx = k.ctx;
          await p.control.checkKey(ctx.tenantId, k.key);
          limit = k.key.data.perMinute;
        } else throw unauthorized();
        if (!bearer) bucket = `key:${ctx.tenantId}:${ctx.actor.id}`;
        else {
          bucket = `user:${ctx.tenantId}:${ctx.actor.id}`;
          limit = cfg.userPerMinute ?? 300;
        }
      }
      const skipRateLimit = route.re.source === '^\\/v1\\/health$' || route.re.source === '^\\/v1\\/ready$';
      const remaining = skipRateLimit ? limit : await p.limiter.hit(bucket, limit, 60);
      info.tenant = ctx?.tenantId;
      if (ctx) {
        const meterPromise = p.tenants.meter(ctx.tenantId).catch(() => undefined);
        execCtx?.waitUntil?.(meterPromise);
      }
      info.actor = ctx?.actor.id;

      let rawBody = '';
      let body;
      if (req.method === 'POST' || req.method === 'PUT') {
        if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY)
          throw new AppError('payload_too_large', 413, 'Request body is too large');
        rawBody = await req.text();
        if (new TextEncoder().encode(rawBody).length > MAX_BODY)
          throw new AppError('payload_too_large', 413, 'Request body is too large');
        if (rawBody && route.auth !== 'none') {
          if (!(req.headers.get('content-type') ?? '').includes('application/json'))
            throw new AppError('unsupported_media_type', 415, 'Send application/json');
          try {
            body = JSON.parse(rawBody);
          } catch {
            throw validation('Request body is not valid JSON');
          }
        } else if (rawBody && (req.headers.get('content-type') ?? '').includes('application/json')) {
          try {
            body = JSON.parse(rawBody);
          } catch {
            body = undefined;
          }
        }
      }
      const params = route.re.exec(url.pathname)?.groups ?? {};
      if (ctx) {
        await p.control.admit(ctx, {
          method: req.method,
          path: url.pathname,
          ip,
          viaKey: !token,
          outletId: params.outletId,
        });
      }
      if (ctx && params.outletId) await p.repo.require(ctx, 'outlet', params.outletId); // 404 for outlets outside the tenant
      const out = await route.handler({ req, url, ctx, token, params, body, rawBody, ip });
      const res = out instanceof Response ? out : json(200, out);
      return done(res, { 'x-ratelimit-remaining': String(remaining) });
    } catch (e) {
      const err = toAppError(e);
      if (err.code === 'internal_error') cfg.onError?.(e, info);
      if (err.status === 401 || err.status === 403)
        securityEvent(cfg.onSecurity, err.status === 401 ? 'auth.unauthorized' : 'auth.forbidden', {
          tenantId: info.tenant,
          actorId: info.actor,
          ip,
          requestId,
          path: info.path,
          status: err.status,
          reason: err.message,
        });
      const extra = err.status === 429 ? { 'retry-after': String(err.details.retryAfterSec ?? 60) } : {};
      if (err.status === 401) extra['www-authenticate'] = 'Bearer';
      return done(json(err.status, err.toJSON()), extra);
    }
  };
}
