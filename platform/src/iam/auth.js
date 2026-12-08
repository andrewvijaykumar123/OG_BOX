import { forbidden, unauthorized, validation } from '../kernel/errors.js';
import { hmacHex, newId, newSecret, safeEqual, sha256Hex } from '../kernel/util.js';
import { systemCtx } from '../kernel/events.js';
import { sanitizeText } from '../kernel/validate.js';
import { ALL_PERMISSIONS, makeCtx, permits, requirePerm } from './rbac.js';

const b64urlToBytes = (s) =>
  Uint8Array.from(
    atob(
      s
        .replace(/-/g, '+')
        .replace(/_/g, '/')
        .padEnd(Math.ceil(s.length / 4) * 4, '='),
    ),
    (c) => c.charCodeAt(0),
  );
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

/**
 * Verify a Firebase Authentication ID token (RS256) against Google's published keys. Checks signature, issuer,
 * audience, expiry and that the email is verified. `jwks` returns `{ keys: [...] }` (cache it in production).
 * @param {string} token
 * @param {{ projectId: string, jwks: () => Promise<{ keys: any[] }>, now?: number }} o
 */
export async function verifyFirebaseIdToken(token, o) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw unauthorized('Malformed token');
  let header;
  let payload;
  try {
    header = b64urlToJson(parts[0]);
    payload = b64urlToJson(parts[1]);
  } catch {
    throw unauthorized('Malformed token');
  }
  if (header.alg !== 'RS256' || !header.kid) throw unauthorized('Unsupported token');
  const jwk = (await o.jwks()).keys.find((k) => k.kid === header.kid);
  if (!jwk) throw unauthorized('Unknown signing key');
  const key = await crypto.subtle.importKey(
    'jwk',
    { ...jwk, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) throw unauthorized('Invalid token signature');
  const now = Math.floor((o.now ?? Date.now()) / 1000);
  if (payload.iss !== `https://securetoken.google.com/${o.projectId}` || payload.aud !== o.projectId)
    throw unauthorized('Wrong token audience');
  if (!payload.sub || typeof payload.exp !== 'number' || payload.exp < now || payload.iat > now + 60)
    throw unauthorized('Token expired');
  if (!payload.email || payload.email_verified !== true) throw unauthorized('Email is not verified');
  return {
    uid: payload.sub,
    email: String(payload.email).toLowerCase(),
    provider: payload.firebase?.sign_in_provider ?? null,
  };
}

/** Fetch and cache Google's Firebase signing keys honouring Cache-Control max-age. */
export function googleJwks(fetchFn = fetch, now = Date.now) {
  let cache = null;
  let until = 0;
  return async () => {
    if (cache && now() < until) return cache;
    const res = await fetchFn(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com',
    );
    if (!res.ok) throw unauthorized('Could not load signing keys');
    cache = await res.json();
    const m = /max-age=(\d+)/.exec(res.headers?.get?.('cache-control') ?? '');
    until = now() + (m ? Number(m[1]) : 3600) * 1000;
    return cache;
  };
}

const SESSION_TTL_MS = 12 * 3_600_000;
const TOUCH_MS = 5 * 60_000;
export const MFA_ROLES = ['owner', 'manager', 'accountant'];

/** Sessions, devices and MFA on top of Firebase sign-in. Server-side sessions can be revoked at any time. */
export class Auth {
  /**
   * @param {import('../kernel/repo.js').Repo} repo
   * @param {{ tenantGate?: (tenantId: string) => Promise<void>, sessionSecret: string, limiter: import('../kernel/ratelimit.js').RateLimiter, mfa: import('./mfa.js').TotpMfa, verifyIdToken: (t: string) => Promise<{ uid: string, email: string }>, now?: () => number, mfaRoles?: string[], mfaRolesFor?: (tenantId: string) => Promise<string[] | undefined>, sessionHoursFor?: (tenantId: string) => Promise<number | undefined> }} deps
   */
  constructor(repo, deps) {
    this.repo = repo;
    this.d = deps;
    this.now = deps.now ?? Date.now;
  }

  async #sign(text) {
    return hmacHex(this.d.sessionSecret, text);
  }

  /**
   * Exchange a Firebase ID token (and MFA code when required) for a session token. Failures are throttled per IP and
   * per account so credentials and codes cannot be brute-forced.
   */
  async login(tenantId, idToken, { deviceId, userAgent = '', ip = '', mfaCode } = /** @type {any} */ ({})) {
    await this.d.limiter.hit(`login:ip:${tenantId}:${ip}`, 30, 600);
    await this.d.tenantGate?.(tenantId);
    const who = await this.d.verifyIdToken(idToken);
    const sys = systemCtx(tenantId, this.now);
    const lockKey = `login:acct:${tenantId}:${who.email}`;
    if ((await this.d.limiter.peek(lockKey, 900)) >= 5) throw forbidden('Too many failed attempts; try again later');
    const staff = (await this.repo.list(sys, 'staff', { where: { email: who.email }, limit: 1 })).items[0];
    if (!staff || staff.data.status !== 'active') {
      await this.d.limiter.hit(lockKey, 1000, 900);
      throw forbidden('No active staff account for this user');
    }
    const roles = (await this.d.mfaRolesFor?.(tenantId)) ?? this.d.mfaRoles ?? MFA_ROLES;
    const enrolled = await this.d.mfa.enrolled(sys, staff.data.userId);
    let mfa = false;
    if (enrolled) {
      if (!mfaCode) throw unauthorized('MFA code required', { mfa: 'required' });
      if (!(await this.d.mfa.verify(sys, staff.data.userId, mfaCode))) {
        await this.d.limiter.hit(lockKey, 1000, 900);
        throw unauthorized('Invalid MFA code');
      }
      mfa = true;
    }
    const mfaPending = roles.includes(staff.data.role) && !enrolled;
    const sid = newId('SES', 16);
    const hours = await this.d.sessionHoursFor?.(tenantId);
    const exp = this.now() + (hours ? hours * 3_600_000 : SESSION_TTL_MS);
    const tx = this.repo.tx(sys);
    tx.insert(
      'session',
      {
        userId: staff.data.userId,
        deviceId: deviceId ?? 'unknown',
        userAgent: sanitizeText(userAgent, 120),
        ipHash: ip ? await sha256Hex(`${tenantId}:${ip}`) : null,
        status: 'active',
        mfa,
        mfaPending,
        expiresAt: new Date(exp).toISOString(),
        lastSeenAt: new Date(this.now()).toISOString(),
      },
      { id: sid, audit: 'session.create' },
    );
    if (deviceId) {
      const dev = await this.repo.get(sys, 'device', `DEV-${staff.data.userId}-${deviceId}`);
      if (dev) tx.update(dev, { lastSeenAt: new Date(this.now()).toISOString() });
      else
        tx.insert(
          'device',
          {
            userId: staff.data.userId,
            deviceId,
            label: sanitizeText(userAgent, 60),
            status: 'active',
            firstSeenAt: new Date(this.now()).toISOString(),
            lastSeenAt: new Date(this.now()).toISOString(),
          },
          { id: `DEV-${staff.data.userId}-${deviceId}` },
        );
    }
    await tx.commit();
    const body = `${tenantId}.${sid}.${exp}`;
    return { token: `${body}.${await this.#sign(body)}`, expiresAt: exp, mfaPending, mfa };
  }

  /** Validate a session token and build the request context from the staff membership. */
  async authenticate(token, { ip } = /** @type {any} */ ({})) {
    const parts = String(token).split('.');
    if (parts.length !== 4) throw unauthorized();
    const [tenantId, sid, exp, sig] = parts;
    if (!safeEqual(await this.#sign(`${tenantId}.${sid}.${exp}`), sig) || Number(exp) < this.now())
      throw unauthorized('Session expired');
    await this.d.tenantGate?.(tenantId);
    const sys = systemCtx(tenantId, this.now);
    const session = await this.repo.get(sys, 'session', sid);
    if (!session || session.data.status !== 'active') throw unauthorized('Session revoked');
    const staff = await this.repo.get(sys, 'staff', `STF-${session.data.userId}`);
    if (!staff || staff.data.status !== 'active') throw unauthorized('Account disabled');
    if (this.now() - Date.parse(session.data.lastSeenAt) > TOUCH_MS) {
      const tx = this.repo.tx(sys);
      tx.update(session, { lastSeenAt: new Date(this.now()).toISOString() });
      await tx.commit().catch(() => undefined);
    }
    return makeCtx({
      tenantId,
      now: this.now,
      ip,
      grants: staff.data.grants,
      denies: staff.data.denies,
      actor: {
        id: staff.data.userId,
        role: staff.data.role,
        outlets: staff.data.allOutlets ? '*' : staff.data.outlets,
        mfa: session.data.mfa,
        deviceId: session.data.deviceId,
        kind: 'user',
      },
    });
  }

  async listSessions(ctx, userId = ctx.actor.id) {
    if (userId !== ctx.actor.id) requirePerm(ctx, 'staff.manage');
    return (await this.repo.listAll(ctx, 'session', { where: { userId } })).map((s) => ({
      id: s.id,
      deviceId: s.data.deviceId,
      status: s.data.status,
      lastSeenAt: s.data.lastSeenAt,
      mfa: s.data.mfa,
    }));
  }

  async revoke(ctx, sessionId) {
    const s = await this.repo.require(ctx, 'session', sessionId);
    if (s.data.userId !== ctx.actor.id) requirePerm(ctx, 'staff.manage');
    const tx = this.repo.tx(ctx);
    tx.update(s, { status: 'revoked', revokedBy: ctx.actor.id }, { audit: 'session.revoke' });
    await tx.commit();
  }

  /** Sign a user out everywhere (lost device, role change, offboarding). */
  async revokeAll(ctx, userId) {
    if (userId !== ctx.actor.id) requirePerm(ctx, 'staff.manage');
    let n = 0;
    for (const s of await this.repo.listAll(ctx, 'session', { where: { userId, status: 'active' } })) {
      const tx = this.repo.tx(ctx);
      tx.update(s, { status: 'revoked', revokedBy: ctx.actor.id }, { audit: 'session.revoke' });
      await tx.commit();
      n++;
    }
    return n;
  }

  async listDevices(ctx, userId = ctx.actor.id) {
    if (userId !== ctx.actor.id) requirePerm(ctx, 'staff.manage');
    return (await this.repo.listAll(ctx, 'device', { where: { userId } })).map((d) => ({
      deviceId: d.data.deviceId,
      label: d.data.label,
      status: d.data.status,
      lastSeenAt: d.data.lastSeenAt,
    }));
  }

  /** Block a device: its sessions stop working at the next request. */
  async blockDevice(ctx, userId, deviceId) {
    requirePerm(ctx, 'staff.manage');
    const dev = await this.repo.require(ctx, 'device', `DEV-${userId}-${deviceId}`);
    const tx = this.repo.tx(ctx);
    tx.update(dev, { status: 'blocked' }, { audit: 'device.block' });
    for (const s of await this.repo.listAll(ctx, 'session', { where: { userId, deviceId, status: 'active' } }))
      tx.update(s, { status: 'revoked', revokedBy: ctx.actor.id });
    await tx.commit();
  }
}

/** API keys scoped by tenant, outlets and permissions. The secret is shown once and only its hash is stored. */
export class ApiKeys {
  /** @param {import('../kernel/repo.js').Repo} repo @param {() => number} [now] @param {(tenantId: string) => Promise<void>} [gate] */
  constructor(repo, now = Date.now, gate = undefined) {
    this.repo = repo;
    this.now = now;
    this.gate = gate;
  }

  async create(ctx, { name, scopes, outlets, expiresInDays = 365, perMinute = 120 }) {
    requirePerm(ctx, 'api.manage');
    if (!name || !Array.isArray(scopes) || !scopes.length) throw validation('name and scopes are required');
    if (ctx.tenantId.includes('.')) throw validation('Tenant id cannot be used in API keys');
    for (const sc of scopes) {
      const known =
        ALL_PERMISSIONS.has(sc) ||
        (sc.endsWith('.*') && [...ALL_PERMISSIONS].some((p) => p.startsWith(sc.slice(0, -1))));
      if (!known || sc === '*') throw validation(`Unknown or forbidden scope ${sc}`);
      if (!permits(ctx.actor.perms, sc)) throw forbidden(`You cannot grant ${sc}`);
    }
    const scope = outlets ?? (ctx.actor.outlets === '*' ? '*' : ctx.actor.outlets);
    if (scope !== '*')
      for (const o of scope)
        if (ctx.actor.outlets !== '*' && !ctx.actor.outlets.includes(o)) throw forbidden('Outlet outside your scope');
    const keyId = newSecret(5);
    const secret = newSecret(24);
    const tx = this.repo.tx(ctx);
    tx.insert(
      'api_key',
      {
        name: sanitizeText(name, 60),
        prefix: keyId,
        hash: await sha256Hex(secret),
        scopes,
        outlets: scope,
        status: 'active',
        createdBy: ctx.actor.id,
        expiresAt: new Date(this.now() + expiresInDays * 86_400_000).toISOString(),
        lastUsedAt: null,
        perMinute,
      },
      { id: `KEY-${keyId}`, audit: 'api_key.create' },
    );
    await tx.commit();
    return { id: `KEY-${keyId}`, key: `ogk.${ctx.tenantId}.${keyId}.${secret}` };
  }

  async revoke(ctx, id) {
    requirePerm(ctx, 'api.manage');
    const k = await this.repo.require(ctx, 'api_key', id);
    const tx = this.repo.tx(ctx);
    tx.update(k, { status: 'revoked' }, { audit: 'api_key.revoke' });
    await tx.commit();
  }

  /** Resolve a presented key to a request context limited to its scopes and outlets. */
  async authenticate(raw) {
    const parts = String(raw).split('.');
    if (parts.length !== 4 || parts[0] !== 'ogk') throw unauthorized('Invalid API key');
    const [, tenantId, keyId, secret] = parts;
    await this.gate?.(tenantId);
    const sys = systemCtx(tenantId, this.now);
    const k = await this.repo.get(sys, 'api_key', `KEY-${keyId}`);
    if (!k || !safeEqual(k.data.hash, await sha256Hex(secret))) throw unauthorized('Invalid API key');
    if (k.data.status !== 'active' || Date.parse(k.data.expiresAt) < this.now())
      throw unauthorized('API key is not active');
    return {
      key: k,
      ctx: makeCtx({
        tenantId,
        now: this.now,
        actor: {
          id: `key:${keyId}`,
          role: 'api',
          kind: 'api_key',
          outlets: k.data.outlets,
          perms: new Set(k.data.scopes),
        },
      }),
    };
  }
}
