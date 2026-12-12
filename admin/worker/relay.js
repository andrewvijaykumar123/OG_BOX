/* Cloudflare Worker for the OG Box admin console. Email and workflow routes are for the signed-in admin only.
     POST /send   sends one email straight away through Gmail SMTP (a few seconds, no GitHub Actions involved).
     POST /       starts a mailer workflow on GitHub (the scheduled fallback and the daily report).
   Background notifications (Web Push, work with the app closed), any signed-in Firebase user unless noted:
     POST /push/sub     registers this device. role "admin" (admin only) gets new-order alerts; role "shop" follows one order or booking the caller owns.
     POST /push/notify  a customer's device reports its new order, booking or cancellation; the Worker checks it in Firestore with the caller's own token, then alerts the admin devices.
     POST /push/status  admin only: tells the customer's device that an order or booking changed status.
     POST /push/test    admin only: sends a test notification to the device that is registering.
     POST /push/unsub   admin only: forgets an admin device.
   Secrets: GMAIL_APP_PASSWORD (Gmail app password of SENDER; /send answers 501 until it is set) and GH_TOKEN (fine-grained
   token, this repo only, Actions: read and write; needed only for POST /). For push: a KV namespace bound as PUSH and the secret
   VAPID_PRIVATE_JWK (the private JWK printed by tools/gen-vapid.mjs); /push/* answers 501 until both exist. */
import { connect } from 'cloudflare:sockets';
import { handleCoupon, releaseCoupon, makeFs } from './coupons.js';

const PROJECT_ID = 'ogbox-d0c4d';
const REPO = 'andrewvijaykumar123/OG_BOX';
const ORIGIN = 'https://ogbox-admin.pages.dev';
const ORIGINS = [ORIGIN, 'https://ogbox.pages.dev'];
const WORKFLOWS = ['mailer.yml', 'daily-report.yml'];
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const SENDER = 'andrewvijaykumar123@gmail.com';
const ALERT_EMAIL = 'andrewvijaykumars@cornerstonetech.co.in';
const SHOP = "OG Box";
const SMTP_HOST = 'smtp.gmail.com';
const SMTP_PORT = 465; // implicit TLS
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const MAX_PER_WINDOW = 120; // emails per 10 minutes, per Worker instance
const MAX_PER_RECIPIENT = 8; // emails per 10 minutes to one address, so the relay cannot be used to mail-bomb someone
const WINDOW_MS = 600000;

const enc = new TextEncoder();
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const json = (bytes) => JSON.parse(new TextDecoder().decode(bytes));

let jwksCache = { keys: [], exp: 0 };
async function getJwks(force = false) {
  if (!force && jwksCache.keys.length && jwksCache.exp > Date.now()) return jwksCache.keys;
  try {
    const r = await fetch(JWKS_URL, { cf: { cacheTtl: 3600, cacheEverything: true }, signal: AbortSignal.timeout(6000) });
    if (r.ok) {
      const data = await r.json();
      if (Array.isArray(data?.keys) && data.keys.length) {
        jwksCache = { keys: data.keys, exp: Date.now() + 3600_000 };
      }
    }
  } catch (e) { /* keep stale keys if available */ }
  return jwksCache.keys;
}

// Verifies a Firebase ID token (signature, audience, issuer, expiry) and returns its claims, or null.
async function verifyUser(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return null;
  const header = json(b64(parts[0]));
  const claims = json(b64(parts[1]));
  if (header.alg !== 'RS256') return null;
  let keys = await getJwks(false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { keys = await getJwks(true); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signed = enc.encode(`${parts[0]}.${parts[1]}`);
  if (!(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(parts[2]), signed))) return null;
  const now = Date.now() / 1000;
  const ok = claims.aud === PROJECT_ID
    && claims.iss === `https://securetoken.google.com/${PROJECT_ID}`
    && claims.exp > now && claims.iat <= now + 60
    && typeof claims.sub === 'string' && claims.sub.length > 0;
  return ok ? claims : null;
}

/* Admin = a password sign-in whose ID token carries the custom claim admin:true. The claim can only be set server-side
   (tests/tools/grant-admin.mjs), so a newly registered account with a matching email is never an admin. */
const isAdminClaims = (claims) => !!claims && !!claims.firebase && claims.firebase.sign_in_provider === 'password' && claims.admin === true;

// Signed-in customers may use these coupon/order routes; everything else outside /push/ is admin only.
const PUBLIC_PATHS = ['/order', '/coupon/check', '/coupon/release'];

const secLog = (event, extra = {}) => { try { console.log(JSON.stringify({ type: 'security', event, ...extra })); } catch (e) { /* logging only */ } };

/* Rate limit shared across Worker instances through KV (in-isolate fast path reduces KV writes by ~80%). */
const memBucket = new Map();
async function kvAllow(env, bucket, limit, windowSec = 600) {
  const slot = Math.floor(Date.now() / 1000 / windowSec);
  const key = `rl:${bucket}:${slot}`;
  const local = (memBucket.get(key) || 0) + 1;
  memBucket.set(key, local);
  if (memBucket.size > 500) memBucket.clear();
  if (local > limit) return false;
  if (!env || !env.PUSH) return true;
  if (local > 1 && local % 5 !== 0 && local < limit - 2) return true;
  try {
    const n = parseInt(await env.PUSH.get(key), 10) || 0;
    if (n >= limit) return false;
    await env.PUSH.put(key, String(Math.max(n + 1, local)), { expirationTtl: Math.max(60, windowSec * 2) });
  } catch (e) { /* fail open: KV outage must not take mail/push down */ }
  return true;
}

/* ---------- Minimal SMTP client (RFC 5321 over an implicit-TLS socket) ---------- */
const toB64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const wrap64 = (text) => (toB64(enc.encode(text)).match(/.{1,76}/g) || ['']).join('\r\n');
const oneLine = (s) => String(s ?? '').replace(/[\r\n\u0000]+/g, ' ').trim();
// RFC 2047 encoded words for non-ASCII header text (split by characters so multi-byte letters are never cut).
const header = (s) => {
  const t = oneLine(s);
  if (/^[\x20-\x7e]*$/.test(t)) return t;
  const chars = Array.from(t);
  const words = [];
  for (let i = 0; i < chars.length; i += 12) words.push(`=?UTF-8?B?${toB64(enc.encode(chars.slice(i, i + 12).join('')))}?=`);
  return words.join('\r\n ');
};

function buildMessage({ from, name, to, subject, text, html, id }) {
  const boundary = `lh_${id}`;
  return [
    `From: ${header(name)} <${from}>`,
    `To: <${to}>`,
    `Reply-To: <${from}>`,
    `Subject: ${header(subject)}`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${id}@ogbox.workers.dev>`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrap64(html),
    `--${boundary}--`,
    ''
  ].join('\r\n');
}

function withTimeout(promise, ms, what) {
  let t;
  return Promise.race([promise, new Promise((_, reject) => { t = setTimeout(() => reject(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t));
}

/* open() returns a socket with { readable, writable } (Workers connect() or a test double). */
async function smtpSend({ open, user, pass, to, subject, text, html, name = SHOP, timeoutMs = 15000 }) {
  const sock = open();
  const reader = sock.readable.getReader();
  const writer = sock.writable.getWriter();
  const dec = new TextDecoder();
  let buf = '';

  async function reply() {
    for (;;) {
      const lines = buf.split('\r\n');
      const done = lines.slice(0, -1).findIndex((l) => /^\d{3}( |$)/.test(l));
      if (done >= 0) {
        buf = lines.slice(done + 1).join('\r\n');
        const last = lines[done];
        return { code: Number(last.slice(0, 3)), text: lines.slice(0, done + 1).map((l) => l.slice(4)).join(' ') };
      }
      const { value, done: closed } = await withTimeout(reader.read(), timeoutMs, 'SMTP read');
      if (closed) throw new Error('SMTP connection closed');
      buf += dec.decode(value, { stream: true });
    }
  }
  const cmd = async (line, ok, secret) => {
    await withTimeout(writer.write(enc.encode(`${line}\r\n`)), timeoutMs, 'SMTP write');
    const r = await reply();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${secret ? 'AUTH' : line.split(' ')[0]} failed: ${r.code} ${r.text.slice(0, 120)}`);
    return r;
  };

  try {
    const hello = await reply();
    if (hello.code !== 220) throw new Error(`SMTP greeting failed: ${hello.code}`);
    await cmd('EHLO ogbox.workers.dev', [250]);
    await cmd(`AUTH PLAIN ${toB64(enc.encode(`\u0000${user}\u0000${pass}`))}`, [235], true);
    await cmd(`MAIL FROM:<${user}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);
    const id = crypto.randomUUID();
    const msg = buildMessage({ from: user, name, to, subject, text, html, id }).replace(/^\./gm, '..');
    await withTimeout(writer.write(enc.encode(`${msg}\r\n.\r\n`)), timeoutMs, 'SMTP write');
    const sent = await reply();
    if (sent.code !== 250) throw new Error(`SMTP DATA failed: ${sent.code} ${sent.text.slice(0, 120)}`);
    try { await writer.write(enc.encode('QUIT\r\n')); } catch (e) { /* already closed */ }
    return { id };
  } finally {
    try { reader.releaseLock(); writer.releaseLock(); } catch (e) { /* ignore */ }
    try { await sock.close(); } catch (e) { /* ignore */ }
  }
}

/* ---------- Request handling ---------- */
const recent = [];
const byRecipient = new Map();
function allowSend(now = Date.now(), to = '') {
  while (recent.length && now - recent[0] > WINDOW_MS) recent.shift();
  if (recent.length >= MAX_PER_WINDOW) return false;
  const times = (byRecipient.get(to) || []).filter((t) => now - t <= WINDOW_MS);
  if (to && times.length >= MAX_PER_RECIPIENT) return false;
  for (const [k, v] of byRecipient) if (!v.some((t) => now - t <= WINDOW_MS)) byRecipient.delete(k);
  recent.push(now);
  if (to) { times.push(now); byRecipient.set(to, times); }
  return true;
}

/* ZeptoMail keys belong to one host (api.zeptomail.<region> or cpaas.zoho.<region>); a key/host mismatch answers 401/403/404, so try the next. */
async function zohoSend(env, { to, subject, text, html }) {
  const key = String(env.ZOHO_API_KEY).trim();
  const hosts = [...new Set([env.ZOHO_HOST || 'cpaas.zoho.in', 'api.zeptomail.in', 'cpaas.zoho.in'])];
  let err = '';
  for (const host of hosts) {
    const res = await fetch(`https://${host}/v1.1/email`, {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: { Authorization: /^Zoho-enczapikey /.test(key) ? key : `Zoho-enczapikey ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        from: { address: env.ZOHO_FROM, name: SHOP },
        to: [{ email_address: { address: to } }],
        reply_to: [{ address: SENDER }],
        subject, textbody: text, htmlbody: html
      })
    });
    if (res.ok) return;
    err = `Zoho ${host} ${res.status} ${(await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 150)}`;
    if (![401, 403, 404].includes(res.status)) break;
  }
  throw new Error(err);
}

async function handleSend(body, env, open) {
  const zoho = !!(env.ZOHO_API_KEY && env.ZOHO_FROM);
  if (!zoho && !env.GMAIL_APP_PASSWORD) return [501, 'Email sending is not configured on the relay'];
  const to = oneLine(body.to).toLowerCase();
  const subject = oneLine(body.subject);
  const text = typeof body.text === 'string' ? body.text : '';
  const html = typeof body.html === 'string' ? body.html : '';
  if (!EMAIL_RE.test(to) || to.length > 120) return [400, 'Invalid recipient'];
  if (!subject || subject.length > 200 || !text || text.length > 30000 || !html || html.length > 150000) return [400, 'Invalid message'];
  if (!allowSend(Date.now(), to)) return [429, 'Too many emails, slow down'];
  if (!(await kvAllow(env, `to:${await hashOf(to)}`, MAX_PER_RECIPIENT)) || !(await kvAllow(env, 'mail', MAX_PER_WINDOW))) return [429, 'Too many emails, slow down'];
  const user = oneLine(env.GMAIL_USER || SENDER).toLowerCase();
  const viaGmail = async () => {
    try {
      return await smtpSend({ open, user, pass: String(env.GMAIL_APP_PASSWORD).replace(/\s+/g, ''), to, subject, text, html });
    } catch (e) {
      if (!/SMTP 4\d\d|timeout|reset|closed/i.test(String(e && e.message))) throw e;
      await new Promise((r) => setTimeout(r, 800));
      return smtpSend({ open, user, pass: String(env.GMAIL_APP_PASSWORD).replace(/\s+/g, ''), to, subject, text, html });
    }
  };
  try {
    let via = zoho ? 'zeptomail' : 'gmail', why = '';
    if (zoho) {
      // A rejected key, unverified sender domain or Zoho outage must not stop mail when Gmail is also configured.
      try { await zohoSend(env, { to, subject, text, html }); } catch (e) {
        if (!env.GMAIL_APP_PASSWORD) throw e;
        via = 'gmail'; why = String(e && e.message).slice(0, 160);
        console.warn('ZeptoMail failed, sent via Gmail:', why);
        await viaGmail();
      }
    } else await viaGmail();
    return [204, null, { via, why }];
  } catch (e) {
    return [502, String(e && e.message || 'SMTP error').slice(0, 200)];
  }
}

const alertCooldown = new Map();
async function sendAlertEmail(env, key, subject, text, open) {
  const now = Date.now();
  if (now - (alertCooldown.get(key) || 0) < 15 * 60000) return;
  alertCooldown.set(key, now);
  if (alertCooldown.size > 100) alertCooldown.clear();
  const to = oneLine(env.ALERT_EMAIL || ALERT_EMAIL).toLowerCase();
  if (!EMAIL_RE.test(to)) return;
  const html = `<pre style="font-family:monospace;font-size:13px;white-space:pre-wrap">${text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</pre>`;
  try {
    if (env.ZOHO_API_KEY && env.ZOHO_FROM) {
      try { await zohoSend(env, { to, subject, text, html }); return; } catch (_) { /* fall back to Gmail */ }
    }
    if (env.GMAIL_APP_PASSWORD && open) {
      const user = oneLine(env.GMAIL_USER || SENDER).toLowerCase();
      await smtpSend({ open, user, pass: String(env.GMAIL_APP_PASSWORD).replace(/\s+/g, ''), to, subject, text, html });
    }
  } catch (e) { console.error('alert email failed:', e && e.message); }
}
const b64u = (bytes) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let i = 0; for (const p of parts) { out.set(p, i); i += p.length; } return out; };

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// aes128gcm body for one push message. `fixed` (an ECDH key pair and a salt) exists so the RFC 8291 test vector can be checked.
async function encryptPayload(sub, plaintext, fixed = {}) {
  const ua = b64(sub.keys.p256dh);
  const auth = b64(sub.keys.auth);
  const eph = fixed.eph || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const prk = await hkdf(auth, secret, concat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = fixed.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, prk, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, prk, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPub.length]), asPub, sealed);
}

let vapidCache = { raw: '', key: null, pub: '' };
async function vapidAuth(endpoint, env) {
  if (vapidCache.raw !== env.VAPID_PRIVATE_JWK || !vapidCache.key) {
    const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    vapidCache = { raw: env.VAPID_PRIVATE_JWK, key, pub: b64u(concat(new Uint8Array([4]), b64(jwk.x), b64(jwk.y))) };
  }
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: `mailto:${SENDER}` })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, vapidCache.key, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${vapidCache.pub}`;
}

// Only the browsers' own push services are ever contacted, never an address a client made up.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
function cleanEndpoint(raw) {
  let u;
  try { u = new URL(String(raw)); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || !PUSH_HOSTS.test(u.hostname) || u.href.length > 700) return null;
  return u.href;
}
function cleanSub(s) {
  if (!s || typeof s !== 'object') return null;
  const endpoint = cleanEndpoint(s.endpoint);
  if (!endpoint) return null;
  const k = s.keys && typeof s.keys === 'object' ? s.keys : {};
  try {
    const p = b64(String(k.p256dh));
    const a = b64(String(k.auth));
    if (p.length !== 65 || p[0] !== 4 || a.length !== 16) return null;
  } catch (e) { return null; }
  return { endpoint, keys: { p256dh: String(k.p256dh), auth: String(k.auth) } };
}

// 'sent', 'gone' (the subscription is dead and should be forgotten) or 'failed'. The last outcome is kept in KV (e:last) and logged, so a silent failure can be found.
let lastPush = '';
async function pushOne(env, sub, payload) {
  let result = 'failed';
  let detail = '';
  try {
    const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
    const r = await fetch(sub.endpoint, {
      method: 'POST',
      headers: { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high', Authorization: await vapidAuth(sub.endpoint, env) },
      body
    });
    detail = `HTTP ${r.status}`;
    if (r.status === 404 || r.status === 410) result = 'gone';
    else if (r.status >= 200 && r.status < 300) result = 'sent';
    else detail += ` ${(await r.text()).replace(/\s+/g, ' ').slice(0, 120)}`;
  } catch (e) { detail = `error ${String((e && e.message) || e).slice(0, 120)}`; }
  lastPush = `${result} (${detail})`;
  console.log(`push ${new URL(sub.endpoint).host} ${lastPush}`);
  if (result !== 'sent') {
    try { await env.PUSH.put('e:last', JSON.stringify({ t: Date.now(), host: new URL(sub.endpoint).host, result, detail, tag: String(payload.g || '') }), { expirationTtl: 7 * 86400 }); } catch (e) { /* diagnostics only */ }
  }
  return result;
}

const hashOf = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].slice(0, 16).map((x) => x.toString(16).padStart(2, '0')).join('');
const ID_RE = { order: /^(?:OG|LH)-[A-Z0-9]{6,10}$/, event: /^EV-[A-Z0-9]{6,10}$/ };
const MAX_ADMIN_DEVICES = 25;
const DAY = 86400;
const SVC = { dine: 'Dine-in', take: 'Takeaway', deliver: 'Home delivery' };
const ORDER_PUSH = {
  accepted: ['Order accepted', 'is accepted and will be cooked shortly.'], cooking: ['Cooking now', 'is being prepared.'], ready: ['Ready!', 'is ready.'],
  out: ['On its way', 'is out for delivery.'], completed: ['Order complete', 'is complete. Thank you!'], rejected: ['Order not accepted', 'could not be accepted.']
};
const EVENT_PUSH = {
  confirmed: ['Booking confirmed', 'is confirmed. See you there!'], declined: ['Booking declined', 'could not be accepted.'],
  cancelled: ['Booking cancelled', 'has been cancelled.'], completed: ['Thank you', 'is complete. Thank you for celebrating with us!']
};

async function readDoc(path, idToken) {
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}`, { headers: { Authorization: `Bearer ${idToken}` } });
  return r.ok ? r.json() : null;
}
function field(doc, k) {
  const v = doc && doc.fields && doc.fields[k];
  if (!v) return undefined;
  if (v.integerValue !== undefined) return Number(v.integerValue);
  return v.stringValue ?? v.doubleValue ?? v.booleanValue;
}
const freshMs = (doc, key = 'createTime') => { const t = Date.parse(doc && doc[key]); return Number.isFinite(t) ? Date.now() - t : Infinity; };

const pushHits = new Map();
function allowPush(uid, now = Date.now()) {
  const times = (pushHits.get(uid) || []).filter((t) => now - t <= WINDOW_MS);
  if (times.length >= 30) { pushHits.set(uid, times); return false; }
  times.push(now);
  pushHits.set(uid, times);
  for (const [k, v] of pushHits) if (!v.some((t) => now - t <= WINDOW_MS)) pushHits.delete(k);
  return true;
}

async function alertAdmins(env, payload) {
  const { keys } = await env.PUSH.list({ prefix: 'a:', limit: MAX_ADMIN_DEVICES });
  let sent = 0;
  await Promise.all(keys.map(async ({ name }) => {
    const rec = await env.PUSH.get(name, 'json');
    if (!rec || !rec.sub) return;
    const res = await pushOne(env, rec.sub, payload);
    if (res === 'sent') sent++;
    if (res === 'gone') await env.PUSH.delete(name);
  }));
  return { devices: keys.length, sent };
}

/* body: parsed JSON; who: { token, claims, admin }. Returns [status, text]. */
async function handlePush(path, body, who, env) {
  if (!env.PUSH || !env.VAPID_PRIVATE_JWK) return [501, 'Notifications are not configured on the relay'];
  if (!allowPush(who.claims.sub)) return [429, 'Too many requests, slow down'];
  const kind = body.k === 'event' ? 'event' : 'order';

  if (path === '/push/sub') {
    const sub = cleanSub(body.sub);
    if (!sub) return [400, 'Invalid subscription'];
    if (body.role === 'admin') {
      if (!who.admin) return [401, 'Unauthorized'];
      const key = `a:${await hashOf(sub.endpoint)}`;
      if (!(await env.PUSH.get(key))) {
        const { keys } = await env.PUSH.list({ prefix: 'a:', limit: MAX_ADMIN_DEVICES + 1 });
        if (keys.length >= MAX_ADMIN_DEVICES) return [429, 'Too many admin devices'];
      }
      await env.PUSH.put(key, JSON.stringify({ sub, ts: Date.now(), ua: oneLine(who.ua).slice(0, 160) }), { expirationTtl: 90 * DAY });
      return [204, null];
    }
    if (!ID_RE[kind].test(String(body.id))) return [400, 'Invalid id'];
    // The caller can only read documents that are theirs, so a successful read proves it is their order or booking.
    if (!(await readDoc(`${kind === 'event' ? 'events' : 'orders'}/${body.id}`, who.token))) return [403, 'Not your order'];
    const first = !(await env.PUSH.get(`o:${body.id}`));
    await env.PUSH.put(`o:${body.id}`, JSON.stringify({ sub, ts: Date.now() }), { expirationTtl: (kind === 'event' ? 120 : 3) * DAY });
    // The customer's first confirmation that alerts work; later registrations of the same order stay quiet.
    if (first) {
      const word = kind === 'event' ? 'Booking' : 'Order';
      await pushOne(env, sub, { t: kind === 'event' ? 'Booking requested' : 'Order received', b: `${word} ${body.id} is in. We will tell you when the status changes.`, g: body.id, h: kind === 'event' ? '#events' : '#orders' });
    }
    return [204, null];
  }

  if (path === '/push/notify') {
    const what = body.k === 'cancel' ? 'cancel' : kind;
    if (!ID_RE[what === 'event' ? 'event' : 'order'].test(String(body.id))) return [400, 'Invalid id'];
    if (what === 'cancel') {
      const orderDoc = await readDoc(`orders/${body.id}`, who.token);
      if (!orderDoc || field(orderDoc, 'uid') !== who.claims.sub) return [403, 'Not found'];
    }
    const doc = await readDoc(`${what === 'event' ? 'events' : what === 'cancel' ? 'status' : 'orders'}/${body.id}`, who.token);
    if (!doc) return [403, 'Not found'];
    if (what === 'cancel' ? (field(doc, 's') !== 'rejected' || field(doc, 'r') !== 'Cancelled by customer' || freshMs(doc, 'updateTime') > 15 * 60000) : freshMs(doc) > 15 * 60000) return [409, 'Too old'];
    const mark = `d:${what}:${body.id}`;
    if (await env.PUSH.get(mark)) return [204, null];
    await env.PUSH.put(mark, '1', { expirationTtl: 3600 });
    const text = what === 'event' ? ['New event request', `${body.id} \u00b7 ${Number(field(doc, 'g')) || 0} guests \u00b7 ${String(field(doc, 'd') || '').slice(0, 10)}`, '#events']
      : what === 'cancel' ? ['Order cancelled', `${body.id} was cancelled by the customer.`, '#orders']
        : ['New order', `${body.id} \u00b7 \u20b9${Number(field(doc, 'total')) || 0} \u00b7 ${SVC[field(doc, 'svc')] || 'Order'}`, '#orders'];
    const out = await alertAdmins(env, { t: text[0], b: text[1], g: `${what}-${body.id}`, h: text[2] });
    if (out.devices && !out.sent) { await env.PUSH.delete(mark); return [502, 'No admin device accepted the notification']; }
    return [204, null];
  }

  if (!who.admin) return [401, 'Unauthorized'];

  if (path === '/push/status') {
    const map = kind === 'event' ? EVENT_PUSH : ORDER_PUSH;
    if (!ID_RE[kind].test(String(body.id)) || !Object.hasOwn(map, body.s)) return [400, 'Invalid status'];
    const rec = await env.PUSH.get(`o:${body.id}`, 'json');
    if (!rec || !rec.sub) return [204, null];
    const reason = body.s === 'rejected' || body.s === 'declined' || body.s === 'cancelled' ? oneLine(body.r).slice(0, 80) : '';
    const word = kind === 'event' ? 'Booking' : 'Order';
    const payload = { t: map[body.s][0], b: `${word} ${body.id} ${map[body.s][1]}${reason ? ` Reason: ${reason}` : ''}`, g: body.id, h: kind === 'event' ? '#events' : '#orders' };
    if ((await pushOne(env, rec.sub, payload)) === 'gone') await env.PUSH.delete(`o:${body.id}`);
    return [204, null];
  }

  if (path === '/push/test') {
    const sub = cleanSub(body.sub);
    if (!sub) return [400, 'Invalid subscription'];
    const res = await pushOne(env, sub, { t: "OG Box", b: 'Notifications are on for this device.', g: 'test', h: '' });
    return res === 'sent' ? [204, null] : [502, `The push service did not accept the message: ${lastPush}`];
  }

  if (path === '/push/unsub') {
    const endpoint = cleanEndpoint(body.endpoint);
    if (!endpoint) return [400, 'Invalid subscription'];
    await env.PUSH.delete(`a:${await hashOf(endpoint)}`);
    return [204, null];
  }
  return [404, 'Not found'];
}

async function verifyPlatformSig(req, rawBody, secret) {
  if (!secret) return false;
  const hdr = req.headers.get('X-Platform-Sig') || '';
  const m = hdr.match(/^t=(\d+),v1=([0-9a-f]{64})$/i);
  if (!m) return false;
  const ts = Number(m[1]);
  if (Math.abs(Date.now() - ts) > 300000) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${rawBody}`));
  const hex = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length !== m[2].length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

function pushToPlatform(env, ctx, event) {
  if (!env.PLATFORM_URL || !env.AYINI_INGEST_KEY) return;
  const base = String(env.PLATFORM_URL).replace(/\/$/, '');
  const p = fetch(`${base}/v1/console/ingest/event`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-ingest-key': env.AYINI_INGEST_KEY },
    body: JSON.stringify({ tenantId: env.AYINI_TENANT || 'ogbox', outletId: env.AYINI_OUTLET || 'OUT-MAIN', event }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
}

const worker = {
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin');
    const cors = {
      'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGIN,
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      Vary: 'Origin',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    };
    const reply = (status, text) => new Response(text || null, { status, headers: cors });
    const path = new URL(req.url).pathname;
    if (req.method === 'OPTIONS') return reply(204);
    if (req.method === 'GET' && path === '/health') {
      let kv = 'ok';
      try { if (env.PUSH) await env.PUSH.get('health:ping'); else kv = 'unconfigured'; } catch (_) { kv = 'error'; }
      const ok = kv === 'ok';
      return new Response(JSON.stringify({
        status: ok ? 'ok' : 'degraded',
        version: env.VERSION || 'dev',
        mail: { zoho: !!(env.ZOHO_API_KEY && env.ZOHO_FROM), gmail: !!env.GMAIL_APP_PASSWORD },
        kv,
        time: new Date().toISOString()
      }), { status: ok ? 200 : 503, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    if (req.method !== 'POST') return reply(405, 'Method not allowed');

    if (path === '/platform-sync') {
      const rawBody = await req.text();
      if (!(await verifyPlatformSig(req, rawBody, env.PLATFORM_SYNC_SECRET))) return reply(401, 'Unauthorized');
      let syncBody;
      try { syncBody = JSON.parse(rawBody); } catch (e) { return reply(400, 'Bad JSON'); }
      const fs = makeFs(env);
      try {
        if (syncBody.action === 'store' && syncBody.patch && typeof syncBody.patch === 'object') {
          await fs.patch('config/store', syncBody.patch);
        } else if (syncBody.action === 'menu' && syncBody.patch && typeof syncBody.patch === 'object') {
          await fs.patch('config/menu', syncBody.patch, true);
        } else if (syncBody.action === 'announcements' && syncBody.data && typeof syncBody.data === 'object') {
          await fs.patch('config/announcements', syncBody.data);
        } else {
          return reply(400, 'Invalid sync action');
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { ...cors, 'Content-Type': 'application/json' } });
      } catch (e) {
        return reply(502, `Sync failed: ${String((e && e.message) || e).slice(0, 100)}`);
      }
    }

    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    let claims = null;
    try { claims = await verifyUser(token); } catch (e) { claims = null; }
    if (!claims) { secLog('relay_bad_token', { path, ip: req.headers.get('cf-connecting-ip') || '' }); return reply(401, 'Unauthorized'); }
    const admin = isAdminClaims(claims);
    if (!path.startsWith('/push/') && !PUBLIC_PATHS.includes(path) && !admin) { secLog('relay_not_admin', { path, uid: claims.sub }); return reply(401, 'Unauthorized'); }
    if (!(await kvAllow(env, `${admin ? 'a' : 'u'}:${claims.sub}`, admin ? 600 : 120))) return reply(429, 'Too many requests, slow down');

    let body;
    try { body = await req.json(); } catch (e) { return reply(400, 'Bad request'); }
    if (!body || typeof body !== 'object') return reply(400, 'Bad request');

    if (path === '/order' || path.startsWith('/coupon/')) {
      const limit = path === '/order' ? 12 : path === '/coupon/check' ? 60 : 120;
      if (!(await kvAllow(env, `c:${path}:${claims.sub}`, limit))) { secLog('coupon_rate_limited', { path, uid: claims.sub }); return reply(429, 'Too many requests, slow down'); }
      try {
        const deps = { log: (event, extra) => secLog(event, { uid: claims.sub, ...extra }) };
        const who = { claims, admin };
        const [status, out] = path === '/coupon/release' ? await releaseCoupon(body, who, env, deps) : await handleCoupon(path, body, who, env, deps);
        if (path === '/order' && status === 200 && out && out.id) {
          pushToPlatform(env, ctx, { type: 'order_placed', id: out.id, total: out.total, disc: out.disc || 0, svc: body.svc || 'dine', pay: body.pay || 'counter', items: body.it || body.items || [], ts: Date.now() });
        }
        return new Response(JSON.stringify(out), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
      } catch (e) {
        const msg = String((e && e.message) || e).slice(0, 120);
        secLog('coupon_error', { path, message: msg });
        const p = sendAlertEmail(env, `relay:${path}`, `[ALERT] OG Box Relay ${path} 502`, `Path: ${path}\nError: ${msg}`);
        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
        return reply(502, 'Coupon service failed');
      }
    }

    if (path.startsWith('/push/')) {
      try {
        const [status, text] = await handlePush(path, body, { token, claims, admin, ua: req.headers.get('User-Agent') || '' }, env);
        if (status < 300) {
          if (path === '/push/status' && body.id && body.s) pushToPlatform(env, ctx, { type: body.k === 'event' ? 'event_status' : 'order_status', id: body.id, status: body.s, total: body.total, ts: Date.now() });
          else if (path === '/push/notify' && body.id) pushToPlatform(env, ctx, { type: body.k === 'cancel' ? 'order_status' : (body.k === 'event' ? 'event_booking' : 'order_placed'), id: body.id, status: body.k === 'cancel' ? 'rejected' : 'pending', total: body.total, disc: body.disc, svc: body.svc, pay: body.pay, items: body.it || body.items, ts: body.ts || Date.now() });
        }
        return reply(status, text);
      } catch (e) { return reply(502, 'Push failed'); }
    }

    if (path === '/send') {
      const open = () => connect({ hostname: SMTP_HOST, port: SMTP_PORT }, { secureTransport: 'on', allowHalfOpen: false });
      const [status, text, how] = await handleSend(body, env, open);
      if (status >= 500) {
        const p = sendAlertEmail(env, 'relay:send', '[ALERT] OG Box Relay /send failure', `Status: ${status}\nDetail: ${text}\nRecipient: ${oneLine(body.to)}`, open);
        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
      }
      if (!how) return reply(status, text);
      return new Response(null, { status, headers: { ...cors, 'X-Mail-Via': how.via, 'X-Mail-Why': how.why.replace(/[^\x20-\x7E]/g, ' '), 'Access-Control-Expose-Headers': 'X-Mail-Via, X-Mail-Why' } });
    }

    if (!WORKFLOWS.includes(body.workflow)) return reply(400, 'Unknown workflow');
    const inputs = body.workflow === 'daily-report.yml' && /^\d{4}-\d{2}-\d{2}$/.test(body.date || '') ? { date: body.date } : undefined;

    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${body.workflow}/dispatches`, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${env.GH_TOKEN}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ogbox-relay',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ref: 'main', ...(inputs ? { inputs } : {}) })
    });
    let detail = '';
    if (r.status !== 204) {
      try { detail = String((await r.json()).message || '').slice(0, 120); } catch (e) { /* no body */ }
      const p = sendAlertEmail(env, `relay:gh:${body.workflow}`, `[ALERT] OG Box Relay GitHub dispatch failed`, `Workflow: ${body.workflow}\nHTTP: ${r.status}\nDetail: ${detail}`);
      if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    }
    return reply(r.status === 204 ? 204 : 502, r.status === 204 ? null : `GitHub ${r.status}: ${detail}`);
  }
};

export default worker;
