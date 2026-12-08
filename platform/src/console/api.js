import { AppError, notFound, toAppError, unauthorized, validation } from '../kernel/errors.js';
import { newId, safeEqual } from '../kernel/util.js';
import { ingestRollups } from './ingest.js';
import { narrate } from './anomaly.js';
import { PLANS } from './tenants.js';

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
};
const MAX_BODY = 64 * 1024;
const MAX_INGEST = 1024 * 1024;
const ID = '[A-Za-z0-9_-]{1,40}';

const csvCell = (v) => {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // blocks spreadsheet formula injection
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
const toCsv = (cols, rows) =>
  [cols.map((c) => csvCell(c.h)).join(','), ...rows.map((r) => cols.map((c) => csvCell(c.v(r))).join(','))].join('\n');
const rupees = (p) => (p / 100).toFixed(2);
const pct = (b) => (b === null || b === undefined ? '' : (b / 100).toFixed(2));

/**
 * Ayini console API (`/v1/console/*`). Completely separate from the tenant API: it has its own principal, never builds a
 * tenant request context, and every response is `no-store`. Read endpoints serve rollups; changes are audited.
 * @param {any} p platform
 * @param {{ allowedOrigins?: string[], ingestKey?: string, logger?: (l: any) => void }} [cfg]
 */
export function createConsoleApi(p, cfg = {}) {
  const origins = new Set(cfg.allowedOrigins ?? []);
  const { console: auth, tenants, insights, anomalies, rollups } = p;
  const ok = (data, extra = {}) =>
    new Response(JSON.stringify(data), { status: 200, headers: { ...HEADERS, ...extra } });
  const cached = (data) => ok(data, { 'cache-control': 'private, max-age=30' });
  const confirm = async (ctx, body) => {
    await auth.confirm({ password: body?.confirm?.password, code: body?.confirm?.code }, ctx.ip);
  };

  /** @type {{ method: string, re: RegExp, auth?: boolean, max?: number, h: (c: any) => Promise<any> }[]} */
  const routes = [
    {
      method: 'POST',
      re: /^\/ingest$/,
      auth: false,
      max: MAX_INGEST,
      h: async (c) => {
        const key = cfg.ingestKey;
        if (!key || !safeEqual(c.req.headers.get('x-ingest-key') ?? '', key)) throw unauthorized();
        await p.limiter.hit(`console:ingest:${c.ip}`, 60, 60);
        const r = await ingestRollups(p, c.body);
        await auth.audit('ingest', 'ingest.rollups', c.body?.tenantId ?? null, { rows: r.stored }, c.ip);
        return r;
      },
    },
    { method: 'POST', re: /^\/auth\/login$/, auth: false, h: (c) => auth.login(c.body ?? {}, c.ip) },
    { method: 'POST', re: /^\/auth\/logout$/, h: async (c) => (await auth.logout(c.session, c.ip), { ok: true }) },
    { method: 'GET', re: /^\/me$/, h: async (c) => ({ actor: c.session.actor, mfa: !!auth.admin.totp, plans: PLANS }) },
    {
      method: 'GET',
      re: /^\/overview$/,
      h: async (c) => {
        const pf = await insights.portfolio(c.q);
        return cached({ ...pf, narrative: narrate(pf) });
      },
    },
    { method: 'GET', re: /^\/brands$/, h: async () => cached({ brands: await tenants.list() }) },
    {
      method: 'POST',
      re: /^\/brands$/,
      h: async (c) => {
        await confirm(c, c.body);
        return tenants.onboard(c.body?.brand, c.session.actor);
      },
    },
    {
      method: 'GET',
      re: new RegExp(`^/brands/(?<id>${ID})$`),
      h: async (c) => cached(await insights.brand(c.m.id, c.q)),
    },
    {
      method: 'GET',
      re: new RegExp(`^/brands/(?<id>${ID})/branches/(?<oid>${ID})$`),
      h: async (c) => cached(await insights.branch(c.m.id, c.m.oid, c.q)),
    },
    {
      method: 'POST',
      re: new RegExp(`^/brands/(?<id>${ID})/status$`),
      h: async (c) => {
        await confirm(c, c.body);
        return tenants.setStatus(c.m.id, c.body?.status, c.body?.reason);
      },
    },
    {
      method: 'POST',
      re: new RegExp(`^/brands/(?<id>${ID})/plan$`),
      h: async (c) => {
        await confirm(c, c.body);
        return tenants.setPlan(c.m.id, c.body?.plan);
      },
    },
    {
      method: 'POST',
      re: new RegExp(`^/brands/(?<id>${ID})/rebuild$`),
      h: async (c) => {
        const { from, to } = c.body ?? {};
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? '') || from > to)
          throw validation('Send from and to as YYYY-MM-DD');
        if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000)
          throw validation('Rebuild at most 400 days at a time');
        await tenants.require(c.m.id);
        const days = await rollups.backfill(c.m.id, from, to);
        await auth.audit(c.session.actor, 'rollup.rebuild', c.m.id, { from, to, days }, c.ip);
        return { days };
      },
    },
    {
      method: 'GET',
      re: /^\/compare$/,
      h: async (c) => cached(await insights.compare((c.q.ids ?? '').split(',').filter(Boolean), c.q)),
    },
    {
      method: 'GET',
      re: /^\/alerts$/,
      h: async (c) => ({
        alerts: await anomalies.list({
          status: c.q.status === 'acknowledged' ? 'acknowledged' : 'open',
          tenantId: c.q.brand,
        }),
      }),
    },
    {
      method: 'POST',
      re: /^\/alerts\/scan$/,
      h: async (c) => {
        const created = await anomalies.scan({ lookbackDays: Math.min(30, Number(c.body?.days) || 3) });
        await auth.audit(c.session.actor, 'alerts.scan', null, { created }, c.ip);
        return { created };
      },
    },
    {
      method: 'POST',
      re: new RegExp(`^/alerts/(?<id>ALT-[A-Z0-9]+)/ack$`),
      h: async (c) => {
        if (!(await anomalies.acknowledge(c.m.id))) throw notFound('Alert');
        await auth.audit(c.session.actor, 'alert.ack', c.m.id, {}, c.ip);
        return { ok: true };
      },
    },
    {
      method: 'GET',
      re: /^\/usage$/,
      h: async (c) => {
        const month = /^\d{4}-\d{2}$/.test(c.q.month ?? '') ? c.q.month : (await insights.asOf()).slice(0, 7);
        return cached({ month, tenants: await tenants.usage(month), plans: PLANS });
      },
    },
    {
      method: 'GET',
      re: /^\/audit$/,
      h: async (c) => ({
        entries: await auth.auditList({ before: c.q.before, limit: 100 }),
        brokenAt: c.q.before ? null : await auth.verifyAudit(),
      }),
    },
    {
      method: 'GET',
      re: /^\/export\/(?<what>brands|branches|daily)\.csv$/,
      h: async (c) => {
        await auth.audit(c.session.actor, 'export', c.m.what, { days: c.q.days }, c.ip);
        let csv;
        if (c.m.what === 'daily') {
          const pf = await insights.portfolio(c.q);
          csv = toCsv(
            [
              { h: 'date', v: (r) => r.d },
              { h: 'orders', v: (r) => r.orders },
              { h: 'net_sales_inr', v: (r) => rupees(r.net) },
              { h: 'takings_inr', v: (r) => rupees(r.takings) },
            ],
            pf.series,
          );
        } else {
          const pf = await insights.portfolio(c.q);
          const base = [
            { h: 'orders', v: (r) => r.orders },
            { h: 'net_sales_inr', v: (r) => rupees(r.net) },
            { h: 'takings_inr', v: (r) => rupees(r.takings) },
            { h: 'avg_bill_inr', v: (r) => rupees(r.aov) },
            { h: 'growth_pct', v: (r) => pct(r.growthBps) },
            { h: 'refund_pct', v: (r) => pct(r.refundBps) },
            { h: 'repeat_pct', v: (r) => pct(r.repeatBps) },
            { h: 'prep_on_time_pct', v: (r) => pct(r.prepOnTimeBps) },
            { h: 'health', v: (r) => r.health.score },
          ];
          csv =
            c.m.what === 'brands'
              ? toCsv(
                  [
                    { h: 'brand', v: (r) => r.name },
                    { h: 'status', v: (r) => r.status },
                    { h: 'plan', v: (r) => r.plan },
                    { h: 'branches', v: (r) => r.outlets },
                    ...base,
                  ],
                  pf.brands,
                )
              : toCsv(
                  [
                    { h: 'brand', v: (r) => r.brand },
                    { h: 'branch', v: (r) => r.name },
                    { h: 'city', v: (r) => r.city },
                    ...base,
                  ],
                  pf.branches,
                );
        }
        return new Response(csv, {
          status: 200,
          headers: {
            ...HEADERS,
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="ayini-${c.m.what}.csv"`,
          },
        });
      },
    },
  ];

  return async function handle(req) {
    const url = new URL(req.url);
    const origin = req.headers.get('origin');
    const cors = origin && origins.has(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
    const finish = (res) => {
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    };
    if (req.method === 'OPTIONS') {
      const good = !!cors['access-control-allow-origin'];
      return new Response(null, {
        status: good ? 204 : 403,
        headers: good
          ? {
              ...cors,
              'access-control-allow-methods': 'GET,POST,OPTIONS',
              'access-control-allow-headers': 'authorization,content-type',
              'access-control-max-age': '600',
            }
          : {},
      });
    }
    const started = Date.now();
    const requestId = newId('CRQ');
    const path = url.pathname.replace(/^\/v1\/console/, '');
    try {
      const route = routes.find((r) => r.method === req.method && r.re.test(path));
      if (!route) throw notFound('Route');
      if (!auth.enabled && !(route.max && cfg.ingestKey))
        throw new AppError('service_unavailable', 503, 'The Ayini console is not configured');
      const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
      const ctx = {
        req,
        ip,
        q: Object.fromEntries(url.searchParams),
        m: route.re.exec(path)?.groups ?? {},
        body: undefined,
        session: null,
      };
      if (route.auth !== false) {
        const bearer = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
        if (!bearer) throw unauthorized();
        ctx.session = await auth.authenticate(bearer);
        tenants.actor = ctx.session.actor;
        await p.limiter.hit(`console:req:${ctx.session.id}`, 240, 60);
      }
      if (req.method === 'POST') {
        const text = await req.text();
        if (text.length > (route.max ?? MAX_BODY))
          throw new AppError('payload_too_large', 413, 'Request body is too large');
        if (text) {
          try {
            ctx.body = JSON.parse(text);
          } catch {
            throw validation('Request body is not valid JSON');
          }
        }
      }
      const out = await route.h(ctx);
      cfg.logger?.({ requestId, path, status: 200, ms: Date.now() - started });
      return finish(out instanceof Response ? out : ok(out));
    } catch (e) {
      const err = toAppError(e);
      cfg.logger?.({ requestId, path, status: err.status, code: err.code, ms: Date.now() - started });
      const extra = err.status === 429 ? { 'retry-after': String(err.details?.retryAfterSec ?? 60) } : {};
      return finish(
        new Response(JSON.stringify(err.toJSON()), { status: err.status, headers: { ...HEADERS, ...extra } }),
      );
    }
  };
}
