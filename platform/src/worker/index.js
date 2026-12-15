import { D1Db, TursoDb } from '../kernel/db.js';
import { createPlatform } from '../platform.js';
import { createApi } from '../api/router.js';
import { createConsoleApi } from '../console/api.js';
import { createProvider } from '../pay/providers.js';
import { WhatsAppCloudProvider } from '../engage/notifications.js';
import { HttpBridgePrinter } from '../ops/print.js';
import { HttpForecaster } from '../insights/forecast.js';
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

const _alertCooldown = new Map();
async function sendPlatformAlert(env, key, subject, text) {
  const apiKey = String(env.ZOHO_API_KEY || '').trim();
  if (!apiKey) return;
  const now = Date.now();
  if (now - (_alertCooldown.get(key) || 0) < 15 * 60_000) return;
  _alertCooldown.set(key, now);
  if (_alertCooldown.size > 100) _alertCooldown.clear();
  const host = String(env.ZOHO_HOST || 'cpaas.zoho.in').trim();
  const from = String(env.ZOHO_FROM || 'noreply@cornerstonetech.co.in').trim();
  const to = String(env.ALERT_EMAIL || 'andrewvijaykumars@cornerstonetech.co.in').trim();
  try {
    await fetch(`https://${host}/v1.1/email`, {
      method: 'POST',
      signal: AbortSignal.timeout(6000),
      headers: {
        Authorization: apiKey.startsWith('Zoho-enczapikey') ? apiKey : `Zoho-enczapikey ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: { address: from, name: 'OG Box Platform Watchdog' },
        to: [{ email_address: { address: to } }],
        subject: String(subject)
          .replace(/[\r\n]+/g, ' ')
          .slice(0, 200),
        textbody: text,
      }),
    });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', job: 'alert_email', error: String(e?.message ?? e) }));
  }
}

async function probeEcosystem(env) {
  if (env.WATCHDOG_ENABLED === '0') return;
  const targets = [
    ['Storefront', 'https://ogbox.pages.dev/'],
    ['Admin', 'https://ogbox-admin.pages.dev/'],
    ['Ayini', 'https://ayini-1q7.pages.dev/'],
    ['Relay', 'https://ogbox.andrewvijaykumar123.workers.dev/health'],
  ];
  const failures = [];
  for (const [name, url] of targets) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) failures.push(`${name}: HTTP ${res.status}`);
    } catch (e) {
      failures.push(`${name}: ${String(e?.message ?? e).slice(0, 80)}`);
    }
  }
  if (failures.length) {
    await sendPlatformAlert(
      env,
      `cron:${failures.map((f) => f.split(':')[0]).join(',')}`,
      `[ALERT] OG Box (Cloudflare Cron) — ${failures.length} check(s) failed`,
      `Detected by ogbox-platform scheduled cron:\n\n${failures.join('\n')}\nTime: ${new Date().toISOString()}`,
    );
  }
}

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
    onError: (e, info) => {
      const msg = String(e?.message ?? e);
      console.error(JSON.stringify({ level: 'error', ...info, error: msg }));
      void sendPlatformAlert(
        env,
        `api:${info?.path || '500'}`,
        `[ALERT] OG Box Platform API 500`,
        `Path: ${info?.path}\nError: ${msg}`,
      );
    },
  });
  const consoleApi = createConsoleApi(platform, {
    allowedOrigins: origins,
    ingestKey: env.INGEST_KEY,
    onSecurity,
    trustedIpSecret: env.TRUSTED_IP_SECRET,
    relaySyncUrl: env.RELAY_SYNC_URL,
    relaySyncSecret: env.PLATFORM_SYNC_SECRET,
    logger: (line) => console.log(JSON.stringify({ app: 'ayini', ...line })),
    onError: (e, info) => {
      const msg = String(e?.message ?? e);
      console.error(JSON.stringify({ app: 'ayini', level: 'error', ...info, error: msg }));
      void sendPlatformAlert(
        env,
        `ayini:${info?.path || '500'}`,
        `[ALERT] Ayini Console API 500`,
        `Path: ${info?.path}\nError: ${msg}`,
      );
    },
  });
  let tursoReady = null;
  const ready = env.TURSO_DATABASE_URL
    ? () => {
        if (!tursoReady) {
          tursoReady = (async () => {
            await db.first('SELECT 1 AS ok');
            const cols = await db.all(`PRAGMA table_info('rate_limits')`);
            if (cols.length && !cols.some((c) => c.name === 'expires_at')) {
              try {
                await db.run(`ALTER TABLE rate_limits ADD COLUMN expires_at INTEGER NOT NULL DEFAULT 0`);
              } catch (e) {
                if (!/duplicate column/i.test(String(e?.message ?? e))) throw e;
              }
            }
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
    ready,
    api: async (req, execCtx) => {
      await ready();
      const res = new URL(req.url).pathname.startsWith('/v1/console/')
        ? await consoleApi(req, execCtx)
        : await api(req, execCtx);
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && execCtx?.waitUntil)
        execCtx.waitUntil(platform.bus.drainAll().catch(() => {}));
      return res;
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
      const msg = String(e?.message ?? e);
      console.error(JSON.stringify({ level: 'fatal', error: msg }));
      const p = sendPlatformAlert(env, 'platform:fatal', '[ALERT] OG Box Platform Worker Fatal 503', `Error: ${msg}`);
      if (execCtx?.waitUntil) execCtx.waitUntil(p);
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
    try {
      const inst = instance(env);
      await inst.ready();
      const out = await runMaintenance(inst.platform);
      console.log(JSON.stringify({ level: 'info', job: 'maintenance', ...out }));
      await probeEcosystem(env);
    } catch (e) {
      const msg = String(e?.message ?? e);
      console.error(JSON.stringify({ level: 'error', job: 'scheduled', error: msg }));
      await sendPlatformAlert(env, 'platform:cron', '[ALERT] OG Box Platform Scheduled Job Failed', `Error: ${msg}`);
    }
  },
};
