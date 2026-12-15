import { AppError, forbidden, notFound, toAppError, unauthorized, validation } from '../kernel/errors.js';
import { newId, safeEqual } from '../kernel/util.js';
import { ingestEvent, ingestRollups } from './ingest.js';
import { askAyini, eventsSummary, financeSummary, growthSummary, menuIntel, tallyExport } from './intel.js';
import { narrate } from './anomaly.js';
import { PLANS } from './tenants.js';
import { ROLES, can } from './access.js';
import { clientIp, securityEvent } from '../kernel/security.js';

const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'strict-transport-security': 'max-age=63072000; includeSubDomains',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'permissions-policy': 'geolocation=(), camera=(), microphone=()',
  'cross-origin-resource-policy': 'same-site',
};
const MAX_BODY = 64 * 1024;
const MAX_INGEST = 1024 * 1024;
const ID = '[A-Za-z0-9_-]{1,40}';

async function pushRelaySync(cfg, tenantId, action, payload) {
  if (!cfg.relaySyncUrl || !cfg.relaySyncSecret) return;
  if (tenantId && tenantId !== 'ogbox' && tenantId !== '*') return;
  const body = JSON.stringify({ action, ...payload });
  const ts = Date.now();
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(cfg.relaySyncSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  await fetch(`${String(cfg.relaySyncUrl).replace(/\/$/, '')}/platform-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Platform-Sig': `t=${ts},v1=${hex}` },
    body,
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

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
 * @param {{ allowedOrigins?: string[], ingestKey?: string, logger?: (l: any) => void, onError?: (e: any, info: any) => void, onSecurity?: (l: any) => void, trustedIpSecret?: string, relaySyncUrl?: string, relaySyncSecret?: string }} [cfg]
 */
export function createConsoleApi(p, cfg = {}) {
  const origins = new Set(cfg.allowedOrigins ?? []);
  const { console: auth, tenants, insights, anomalies, rollups, control, users, support, pbilling, menuPub } = p;
  const approvals = p.approvals2;
  const ok = (data, extra = {}) =>
    new Response(JSON.stringify(data), { status: 200, headers: { ...HEADERS, ...extra } });
  const cached = (data) => ok(data, { 'cache-control': 'no-store' });
  const confirm = async (ctx, body) => {
    await auth.confirm(ctx.session, { password: body?.confirm?.password, code: body?.confirm?.code }, ctx.ip);
  };

  const syncControlPatch = (tenantId, patch) => {
    if (!patch) return null;
    const storePatch = {};
    if (Array.isArray(patch.disabledOutlets)) storePatch.open = patch.disabledOutlets.length === 0;
    const kc = patch.config?.kill?.channels;
    if (Array.isArray(kc)) storePatch.del = !kc.includes('deliver');
    return Object.keys(storePatch).length ? pushRelaySync(cfg, tenantId, 'store', { patch: storePatch }) : null;
  };
  const exec = {
    'tenant.state': async (d, who) => tenants.setState(d.id, d.state, d.reason, who.requestedBy),
    'tenant.plan': async (d, who) => tenants.setPlan(d.id, d.plan, who.requestedBy),
    'tenant.erase': async (d, who) => tenants.erase(d.id, d.slug, 30, who.requestedBy),
    'control.update': async (d, who) => {
      const res = await control.update(d.id, d.patch, { actor: who.requestedBy, reason: d.reason });
      void syncControlPatch(d.id, d.patch);
      return res;
    },
    'control.rollback': async (d, who) => {
      const res = await control.rollback(d.id, d.version, { actor: who.requestedBy, reason: d.reason });
      const kc = res?.doc?.config?.kill?.channels;
      const dis = res?.doc?.disabledOutlets;
      void syncControlPatch(d.id, { config: { kill: { channels: kc } }, disabledOutlets: dis });
      return res;
    },
  };
  for (const [name, fn] of Object.entries(exec)) approvals.register(name, fn);
  const sensitive = async (c, action, tenantId, payload) => {
    await confirm(c, c.body);
    return approvals.submit(action, tenantId, payload, c.session, () =>
      exec[action](payload, { requestedBy: c.session.actor }),
    );
  };
  const tenantRoute = (method, tail, perm, h, extra = {}) => ({
    method,
    re: new RegExp(`^/brands/(?<id>${ID})${tail}$`),
    perm,
    h,
    ...extra,
  });

  /** @type {{ method: string, re: RegExp, auth?: boolean, max?: number, perm?: string, h: (c: any) => Promise<any> }[]} */
  const routes = [
    {
      method: 'POST',
      re: /^\/ingest\/event$/,
      auth: false,
      max: MAX_INGEST,
      h: async (c) => {
        await p.limiter.hit(`console:ingest:${c.ip}`, 300, 60);
        const key = cfg.ingestKey;
        if (!key || !safeEqual(c.req.headers.get('x-ingest-key') ?? '', key)) throw unauthorized();
        return ingestEvent(p, c.body);
      },
    },
    {
      method: 'POST',
      re: /^\/ingest$/,
      auth: false,
      max: MAX_INGEST,
      h: async (c) => {
        await p.limiter.hit(`console:ingest:${c.ip}`, 60, 60);
        const key = cfg.ingestKey;
        if (!key || !safeEqual(c.req.headers.get('x-ingest-key') ?? '', key)) throw unauthorized();
        const r = await ingestRollups(p, c.body);
        await auth.audit('ingest', 'ingest.rollups', c.body?.tenantId ?? null, { rows: r.stored }, c.ip);
        return r;
      },
    },
    { method: 'POST', re: /^\/auth\/login$/, auth: false, h: (c) => auth.login(c.body ?? {}, c.ip) },
    { method: 'POST', re: /^\/auth\/logout$/, h: async (c) => (await auth.logout(c.session, c.ip), { ok: true }) },
    {
      method: 'GET',
      re: /^\/me$/,
      h: async (c) => {
        const userMfa = c.session.userId
          ? !!(await p.db.first('SELECT totp FROM console_users WHERE id = ?', [c.session.userId]))?.totp
          : !!auth.admin.totp;
        return {
          actor: c.session.actor,
          role: c.session.role,
          root: !c.session.userId,
          permissions: ROLES[c.session.role]?.includes('*') ? ['*'] : (ROLES[c.session.role] ?? []),
          mfa: userMfa,
          plans: PLANS,
          makerChecker: await approvals.setting(),
        };
      },
    },
    {
      method: 'POST',
      re: /^\/me\/password$/,
      h: (c) => users.changeOwnPassword(c.session, c.body?.current, c.body?.next, c.ip),
    },
    {
      method: 'GET',
      re: /^\/users$/,
      perm: 'users',
      h: async () => ({ users: await users.list(), roles: Object.keys(ROLES) }),
    },
    {
      method: 'POST',
      re: /^\/users$/,
      perm: 'users',
      h: async (c) => (await confirm(c, c.body), users.create(c.body?.user, c.session)),
    },
    {
      method: 'POST',
      re: new RegExp(`^/users/(?<id>${ID})$`),
      perm: 'users',
      h: async (c) => (await confirm(c, c.body), users.update(c.m.id, c.body?.user, c.session)),
    },
    {
      method: 'POST',
      re: /^\/settings\/maker-checker$/,
      perm: 'users',
      h: async (c) => (await confirm(c, c.body), approvals.setMakerChecker(c.body?.on === true, c.session)),
    },
    {
      method: 'GET',
      re: /^\/approvals$/,
      perm: 'approvals',
      h: async (c) => ({
        items: await approvals.list(
          ['pending', 'approved', 'rejected', 'expired'].includes(c.q.status) ? c.q.status : 'pending',
        ),
      }),
    },
    {
      method: 'POST',
      re: new RegExp(`^/approvals/(?<id>APV-[A-Z0-9]+)/decide$`),
      perm: 'approvals',
      h: async (c) => (
        await confirm(c, c.body),
        approvals.decide(c.m.id, c.body?.approve === true, c.session, c.body?.note)
      ),
    },
    {
      method: 'GET',
      re: /^\/live$/,
      h: async () => insights.livePulse(),
    },
    {
      method: 'POST',
      re: /^\/ai\/query$/,
      h: async (c) => askAyini(p, insights, c.body?.question, c.q),
    },
    tenantRoute('GET', '/menu-intel', 'read', async (c) => menuIntel(p, insights, c.m.id, c.q)),
    tenantRoute('GET', '/finance', 'billing', async (c) => financeSummary(p, insights, c.m.id, c.q)),
    tenantRoute('GET', '/growth', 'read', async (c) => growthSummary(p, insights, c.m.id, c.q)),
    tenantRoute('GET', '/events', 'read', async (c) => eventsSummary(p, insights, c.m.id)),
    tenantRoute('GET', '/exports/tally', 'export', async (c) => {
      const xml = await tallyExport(p, insights, c.m.id, c.q);
      return new Response(xml, {
        status: 200,
        headers: {
          'content-type': 'application/xml; charset=utf-8',
          'content-disposition': `attachment; filename="tally-${c.m.id}.xml"`,
          'cache-control': 'no-store',
        },
      });
    }),
    {
      method: 'GET',
      re: /^\/overview$/,
      h: async (c) => {
        const pf = await insights.portfolio(c.q);
        return cached({
          ...pf,
          narrative: narrate(pf),
          receivables: can(c.session.role, 'billing') ? await pbilling.receivables() : null,
        });
      },
    },
    { method: 'GET', re: /^\/brands$/, h: async () => cached({ brands: await tenants.list() }) },
    {
      method: 'POST',
      re: /^\/brands$/,
      perm: 'onboard',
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
    ...['state', 'status'].map((tail) =>
      tenantRoute('POST', `/${tail}`, 'lifecycle', (c) =>
        sensitive(c, 'tenant.state', c.m.id, {
          id: c.m.id,
          state: c.body?.state ?? c.body?.status,
          reason: c.body?.reason,
        }),
      ),
    ),
    tenantRoute('POST', '/plan', 'plan', (c) =>
      sensitive(c, 'tenant.plan', c.m.id, { id: c.m.id, plan: c.body?.plan }),
    ),
    tenantRoute('POST', '/erase', 'lifecycle', (c) =>
      sensitive(c, 'tenant.erase', c.m.id, { id: c.m.id, slug: c.body?.slug }),
    ),
    tenantRoute('GET', '/export\\.json', 'export', async (c) => {
      await auth.audit(c.session.actor, 'export', `${c.m.id}.json`, {}, c.ip);
      return new Response(JSON.stringify(await tenants.exportData(c.m.id)), {
        status: 200,
        headers: { ...HEADERS, 'content-disposition': `attachment; filename="${c.m.id}-export.json"` },
      });
    }),
    tenantRoute('GET', '/controls', 'read', async (c) => control.view(c.m.id)),
    tenantRoute('POST', '/controls', 'control', async (c) => {
      const r = await sensitive(c, 'control.update', c.m.id, {
        id: c.m.id,
        patch: c.body?.patch,
        reason: c.body?.reason,
      });
      if (r && !r.pending && c.body?.patch) c.waitUntil(syncControlPatch(c.m.id, c.body.patch));
      return r;
    }),
    tenantRoute('POST', '/controls/rollback', 'control', (c) =>
      sensitive(c, 'control.rollback', c.m.id, { id: c.m.id, version: c.body?.version, reason: c.body?.reason }),
    ),
    tenantRoute('GET', '/menu', 'menu', (c) => menuPub.overview(c.m.id)),
    tenantRoute('POST', '/menu/publish', 'menu', async (c) => {
      await confirm(c, c.body);
      const r = await menuPub.publish(c.m.id, c.body?.publication, c.session.actor);
      if (r && r.status === 'published' && Array.isArray(c.body?.publication?.changes)) {
        const px = {};
        for (const ch of c.body.publication.changes) {
          if (!Number.isFinite(ch.price)) continue;
          const slug = ch.item?.name
            ? String(ch.item.name)
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, '-')
                .replace(/^-|-$/g, '')
            : ch.itemId;
          if (slug) px[slug] = [`${Date.now()}:${Math.round(ch.price / 100)}`];
        }
        if (Object.keys(px).length) c.waitUntil(pushRelaySync(cfg, c.m.id, 'menu', { patch: { px } }));
      }
      return r;
    }),
    tenantRoute('POST', `/menu/(?<pid>PUB-[A-Z0-9]+)/(?<op>promote|rollback)`, 'menu', async (c) => {
      await confirm(c, c.body);
      return c.m.op === 'promote'
        ? menuPub.promote(c.m.id, c.m.pid, c.session.actor)
        : menuPub.rollback(c.m.id, c.m.pid, c.session.actor);
    }),
    tenantRoute(
      'POST',
      '/support',
      'support',
      async (c) => (await confirm(c, c.body), support.start(c.m.id, c.session, c.body ?? {})),
    ),
    tenantRoute('GET', '/support/view', 'support', async (c) =>
      (await support.hasGrant(c.m.id, c.session)) ? support.view(c.m.id, c.session) : { active: false },
    ),
    tenantRoute('POST', '/support/end', 'support', (c) => support.end(c.m.id, c.session)),
    tenantRoute('GET', '/support/log', 'support', async (c) => ({ items: await support.tenantLog(c.m.id) })),
    {
      method: 'GET',
      re: /^\/invoices$/,
      perm: 'billing',
      h: async (c) => ({
        invoices: await pbilling.list({ status: c.q.status, tenantId: c.q.brand }),
        receivables: await pbilling.receivables(),
      }),
    },
    {
      method: 'POST',
      re: /^\/invoices\/generate$/,
      perm: 'billing',
      h: async (c) => (await confirm(c, c.body), pbilling.generate(c.body?.period, c.session.actor)),
    },
    {
      method: 'GET',
      re: new RegExp(`^/invoices/(?<id>PINV-[A-Za-z0-9_-]+)$`),
      perm: 'billing',
      h: async (c) => pbilling.get(c.m.id),
    },
    {
      method: 'POST',
      re: new RegExp(`^/invoices/(?<id>PINV-[A-Za-z0-9_-]+)/(?<op>pay|void)$`),
      perm: 'billing',
      h: async (c) => {
        await confirm(c, c.body);
        return c.m.op === 'pay'
          ? pbilling.markPaid(c.m.id, c.body?.reference, c.session.actor)
          : pbilling.void(c.m.id, c.session.actor);
      },
    },
    { method: 'GET', re: /^\/announcements$/, perm: 'comms', h: async () => ({ items: await p.announcements.list() }) },
    {
      method: 'POST',
      re: /^\/announcements$/,
      perm: 'comms',
      h: async (c) => {
        const r = await p.announcements.create(c.body?.announcement, c.session.actor);
        c.waitUntil(pushRelaySync(cfg, r.tenantId || 'ogbox', 'announcements', { data: { active: r } }));
        return r;
      },
    },
    {
      method: 'POST',
      re: new RegExp(`^/announcements/(?<id>ANN-[A-Z0-9]+)/cancel$`),
      perm: 'comms',
      h: async (c) => {
        const r = await p.announcements.cancel(c.m.id, c.session.actor);
        c.waitUntil(pushRelaySync(cfg, r?.tenantId || 'ogbox', 'announcements', { data: { active: null } }));
        return r;
      },
    },
    {
      method: 'GET',
      re: /^\/playbooks$/,
      perm: 'playbooks',
      h: async () => ({ items: await p.playbooks.list(), runs: await p.playbooks.runs() }),
    },
    {
      method: 'POST',
      re: /^\/playbooks$/,
      perm: 'playbooks',
      h: async (c) => p.playbooks.create(c.body?.playbook, c.session.actor),
    },
    {
      method: 'POST',
      re: new RegExp(`^/playbooks/(?<id>PBK-[A-Z0-9]+)/(?<op>update|delete)$`),
      perm: 'playbooks',
      h: async (c) =>
        c.m.op === 'delete'
          ? p.playbooks.remove(c.m.id, c.session.actor)
          : p.playbooks.update(c.m.id, { enabled: c.body?.enabled, dryRun: c.body?.dryRun }, c.session.actor),
    },
    {
      method: 'POST',
      re: new RegExp(`^/brands/(?<id>${ID})/rebuild$`),
      perm: 'rebuild',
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
      perm: 'alerts',
      h: async (c) => {
        const created = await anomalies.scan({ lookbackDays: Math.min(30, Number(c.body?.days) || 3) });
        await auth.audit(c.session.actor, 'alerts.scan', null, { created }, c.ip);
        return { created };
      },
    },
    {
      method: 'POST',
      re: new RegExp(`^/alerts/(?<id>ALT-[A-Z0-9]+)/ack$`),
      perm: 'alerts',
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
      perm: 'audit',
      h: async (c) => ({
        entries: await auth.auditList({ before: c.q.before, limit: 100 }),
        brokenAt: c.q.before ? null : await auth.verifyAudit(),
      }),
    },
    {
      method: 'GET',
      re: /^\/export\/(?<what>brands|branches|daily)\.csv$/,
      perm: 'export',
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

  return async function handle(req, execCtx) {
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
              ...HEADERS,
              ...cors,
              'access-control-allow-methods': 'GET,POST,OPTIONS',
              'access-control-allow-headers': 'authorization,content-type',
              'access-control-max-age': '600',
            }
          : { ...HEADERS },
      });
    }
    const started = Date.now();
    const requestId = newId('CRQ');
    const path = url.pathname.replace(/^\/v1\/console/, '');
    let ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
    try {
      const route = routes.find((r) => r.method === req.method && r.re.test(path));
      if (!route) throw notFound('Route');
      if (!auth.enabled && !(route.max && cfg.ingestKey))
        throw new AppError('service_unavailable', 503, 'The Ayini console is not configured');
      ip = await clientIp(req, cfg.trustedIpSecret);
      const ctx = {
        req,
        ip,
        q: Object.fromEntries(url.searchParams),
        m: route.re.exec(path)?.groups ?? {},
        body: undefined,
        session: null,
        waitUntil: (pr) => {
          if (!pr) return;
          if (execCtx?.waitUntil) execCtx.waitUntil(Promise.resolve(pr).catch(() => {}));
        },
      };
      if (route.auth !== false) {
        const bearer = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
        if (!bearer) throw unauthorized();
        ctx.session = await auth.authenticate(bearer);
        if (!can(ctx.session.role, route.perm ?? 'read')) throw forbidden('Your role cannot do this');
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
      if (err.status >= 500) cfg.onError?.(e, { requestId, path, method: req.method });
      if (err.status === 401 || err.status === 403)
        securityEvent(cfg.onSecurity, err.status === 401 ? 'console.unauthorized' : 'console.forbidden', {
          ip,
          requestId,
          path,
          status: err.status,
          reason: err.message,
        });
      const extra = err.status === 429 ? { 'retry-after': String(err.details?.retryAfterSec ?? 60) } : {};
      return finish(
        new Response(JSON.stringify(err.toJSON()), { status: err.status, headers: { ...HEADERS, ...extra } }),
      );
    }
  };
}
