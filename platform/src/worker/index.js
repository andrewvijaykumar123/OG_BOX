import { D1Db, TursoDb } from '../kernel/db.js';
import { createPlatform } from '../platform.js';
import { createApi } from '../api/router.js';
import { createConsoleApi } from '../console/api.js';
import { createProvider } from '../pay/providers.js';
import { WhatsAppCloudProvider } from '../engage/notifications.js';
import { HttpBridgePrinter } from '../ops/print.js';
import { HttpForecaster } from '../insights/forecast.js';
import { MIGRATIONS } from '../migrations/index.js';
import { runMaintenance } from './maintenance.js';

/**
 * Cloudflare Worker entry. Bindings and secrets (see docs/SETUP.md):
 *   DB (D1), PII_KEY, PII_HASH_KEY, SESSION_SECRET, QR_SECRET, FIREBASE_PROJECT_ID,
 *   PUBLIC_BASE, ALLOWED_ORIGINS (comma separated), PROVIDER_CONFIG, WHATSAPP_CONFIG, PRINT_BRIDGE_CONFIG (JSON secrets),
 *   TRUSTED_IP_SECRET (optional; HMAC key shared with the Ayini Pages proxy for x-og-client-ip).
 */
const need = (env, k) => {
  if (!env[k]) throw new Error(`Missing required binding ${k}`);
  return env[k];
};
const jsonEnv = (env, k) => (env[k] ? JSON.parse(env[k]) : {});

let cached = null;
let cachedFor = null;

export function build(env, extra = /** @type {any} */ ({})) {
  const onSecurity = (line) => console.log(JSON.stringify(line));
  const providers = jsonEnv(env, 'PROVIDER_CONFIG'); // { "<tenant>": { "razorpay": {...}, "cashfree": {...} } }
  const wa = jsonEnv(env, 'WHATSAPP_CONFIG'); // { "<tenant>": {phoneNumberId, wabaId, token, appSecret, verifyToken} }
  const bridge = jsonEnv(env, 'PRINT_BRIDGE_CONFIG'); // { "url": "...", "token": "..." }
  const db = env.TURSO_DATABASE_URL
    ? new TursoDb({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
    : new D1Db(need(env, 'DB'));
  const platform = createPlatform({
    db,
    qrSecret: need(env, 'QR_SECRET'),
    publicBase: need(env, 'PUBLIC_BASE'),
    piiKey: need(env, 'PII_KEY'),
    piiHashKey: need(env, 'PII_HASH_KEY'),
    sessionSecret: need(env, 'SESSION_SECRET'),
    firebaseProjectId: need(env, 'FIREBASE_PROJECT_ID'),
    providers: async (tenantId, name) => {
      const creds = providers[tenantId]?.[name];
      if (!creds) throw new Error(`Payment provider ${name} is not configured for this tenant`);
      return createProvider(name, creds);
    },
    whatsapp: async (tenantId) => {
      if (!wa[tenantId]) throw new Error('WhatsApp is not configured for this tenant');
      return new WhatsAppCloudProvider(wa[tenantId]);
    },
    printers: bridge.url ? { default: new HttpBridgePrinter(bridge) } : {},
    forecaster: env.FORECAST_URL ? new HttpForecaster({ url: env.FORECAST_URL, token: env.FORECAST_TOKEN }) : undefined,
    consoleAdmin: jsonEnv(env, 'CONSOLE_ADMIN').u ? jsonEnv(env, 'CONSOLE_ADMIN') : null,
    onSecurity,
    ...extra,
  });
  const origins = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const api = createApi(platform, {
    allowedOrigins: origins,
    onSecurity,
    trustedIpSecret: env.TRUSTED_IP_SECRET,
    logger: (line) => console.log(JSON.stringify(line)),
    onError: (e, info) => console.error(JSON.stringify({ level: 'error', ...info, error: String(e?.message ?? e) })),
  });
  const consoleApi = createConsoleApi(platform, {
    allowedOrigins: origins,
    ingestKey: env.INGEST_KEY,
    onSecurity,
    trustedIpSecret: env.TRUSTED_IP_SECRET,
    logger: (line) => console.log(JSON.stringify({ app: 'ayini', ...line })),
    onError: (e, info) =>
      console.error(JSON.stringify({ app: 'ayini', level: 'error', ...info, error: String(e?.message ?? e) })),
  });
  let tursoReady = null;
  const ready = env.TURSO_DATABASE_URL
    ? () => {
        if (!tursoReady) {
          tursoReady = (async () => {
            const cols = await db.all(`PRAGMA table_info('rate_limits')`);
            if (cols.length && !cols.some((c) => c.name === 'expires_at')) {
              await db.run(`ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0`);
            }
            const idempotent = MIGRATIONS.filter(
              (m) => m.id === '0005_security' || m.id === '0006_indexes_and_cleanup',
            )
              .flatMap((m) => m.statements)
              .filter((s) => !s.trimStart().toUpperCase().startsWith('ALTER TABLE'))
              .map((sql) => ({ sql }));
            if (idempotent.length) await db.batch(idempotent);
          })().catch((e) => {
            tursoReady = null;
            throw e;
          });
        }
        return tursoReady;
      }
    : async () => {};
  return {
    platform,
    api: async (req, execCtx) => {
      await ready();
      return new URL(req.url).pathname.startsWith('/v1/console/') ? consoleApi(req) : api(req, execCtx);
    },
  };
}

function instance(env) {
  if (!cached || cachedFor !== env) {
    cached = build(env);
    cachedFor = env;
  }
  return cached;
}

export default {
  /** @param {Request} request @param {any} env @param {any} [execCtx] */
  async fetch(request, env, execCtx) {
    try {
      return await instance(env).api(request, execCtx);
    } catch (e) {
      console.error(JSON.stringify({ level: 'fatal', error: String(e?.message ?? e) }));
      return new Response(
        JSON.stringify({ error: { code: 'service_unavailable', message: 'Service is not configured' } }),
        {
          status: 503,
          headers: {
            'content-type': 'application/json',
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          },
        },
      );
    }
  },

  async scheduled(_event, env) {
    const out = await runMaintenance(instance(env).platform);
    console.log(JSON.stringify({ level: 'info', job: 'maintenance', ...out }));
  },
};
