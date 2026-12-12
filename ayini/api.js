const KEY = 'ayini.session';
const IDLE_MS = 30 * 60_000;
let session = null;
try {
  session = JSON.parse(sessionStorage.getItem(KEY) || 'null');
} catch {
  session = null;
}
let lastActive = Date.now();
let lastWrite = 0;
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => (lastActive = Date.now()), { passive: true });

export const auth = {
  get on() {
    return !!session && Date.parse(session.expiresAt) > Date.now() && Date.now() - lastActive < IDLE_MS;
  },
  get actor() {
    return session?.actor;
  },
  get role() {
    return session?.role ?? 'owner';
  },
  get mfa() {
    return !!session?.mfa;
  },
  set(s) {
    session = s;
    sessionStorage.setItem(KEY, JSON.stringify(s));
  },
  clear() {
    session = null;
    sessionStorage.removeItem(KEY);
    cache.clear();
  },
};

/** Mirrors the server's role table so the UI can hide what a role cannot do (the server enforces it regardless). */
const ROLE_PERMS = {
  owner: ['*'],
  support: ['read', 'alerts', 'rebuild', 'support', 'comms', 'menu'],
  finance: ['read', 'export', 'billing', 'plan'],
  analyst: ['read', 'export'],
  auditor: ['read', 'export', 'audit'],
};
export const can = (perm) => !!ROLE_PERMS[auth.role] && (ROLE_PERMS[auth.role].includes('*') || ROLE_PERMS[auth.role].includes(perm));

/** GET responses are cached for 30 s and in-flight duplicates are shared, so switching tabs costs no round trips. */
const cache = new Map();
const TTL = 30_000;

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? `Request failed (${status})`);
    this.status = status;
    this.code = body?.error?.code;
  }
}

export async function api(path, { method = 'GET', body, fresh = false } = {}) {
  if (method === 'GET' && !fresh) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < TTL) return hit.p;
  }
  const p = (async () => {
    const res = await fetch(`/v1/console${path}`, {
      method,
      signal: AbortSignal.timeout(15000),
      // Server GET responses are cacheable for 30 s; skip the browser cache after changes and for forced refreshes.
      cache: fresh || Date.now() - lastWrite < 60_000 ? 'no-store' : 'default',
      headers: { ...(session ? { authorization: `Bearer ${session.token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const type = res.headers.get('content-type') ?? '';
    let data;
    if (type.includes('json')) {
      data = await res.json().catch(() => null);
    } else if (!res.ok) {
      const txt = await res.text().catch(() => '');
      data = txt ? { error: { message: txt.slice(0, 200) } } : null;
    } else {
      data = await res.blob();
    }
    if (!res.ok) {
      if (res.status === 401 && session && path !== '/auth/login') {
        auth.clear();
        dispatchEvent(new Event('ayini:logout'));
      }
      throw new ApiError(res.status, data);
    }
    if (method !== 'GET') {
      lastWrite = Date.now();
      cache.clear();
    }
    return data;
  })();
  if (method === 'GET') {
    cache.set(path, { at: Date.now(), p });
    p.catch(() => cache.delete(path));
  }
  return p;
}

export async function login(username, password, code) {
  const r = await api('/auth/login', { method: 'POST', body: { username, password, code } });
  if (r.token) {
    lastActive = Date.now();
    auth.set(r);
  }
  return r;
}

export async function logout() {
  try {
    await api('/auth/logout', { method: 'POST', body: {} });
  } catch {
    /* session already gone */
  }
  auth.clear();
}
