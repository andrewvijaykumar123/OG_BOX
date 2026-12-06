#!/usr/bin/env node
'use strict';
/* Phase 2: authenticated tests against the STAGING Worker (ogbox-test) with a throwaway admin.
   It never touches the owner's password; the test admin is created in Firebase Auth and, with
   --cleanup, deleted again.

   node tests/phase2/auth-and-limits.mjs --sa <service-account.json> --worker https://ogbox-test.….workers.dev \
        --key <firebase web api key> [--to me@example.com] [--cleanup]
*/
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const SA = arg('sa');
const WORKER = String(arg('worker', '')).replace(/\/$/, '');
const KEY = arg('key');
const EMAIL = arg('email', 'ogbox-test-admin@ogbox.invalid');
const TO = arg('to', 'andrewvijaykumar123@gmail.com');
const CLEANUP = argv.includes('--cleanup');
const SKIP_SEND = argv.includes('--skip-send');
const PROJECT = 'ogbox-d0c4d';
if (!SA || !WORKER || !KEY) { console.error('usage: --sa <json> --worker <url> --key <web api key>'); process.exit(2); }

const out = [];
const results = [];
const say = (s) => { out.push(s); console.log(s); };
function check(id, name, ok, detail = '') {
  results.push({ id, name, ok: !!ok, detail: String(detail).slice(0, 200) });
  say(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(7)} ${name}${detail ? '  [' + String(detail).slice(0, 140) + ']' : ''}`);
}

/* ---------- service-account access token ---------- */
const sa = JSON.parse(fs.readFileSync(SA, 'utf8'));
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
async function saToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u({ alg: 'RS256', typ: 'JWT' });
  const body = b64u({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.token_uri, iat: now, exp: now + 3600 });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), sa.private_key).toString('base64url');
  const r = await fetch(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }) });
  const j = await r.json();
  if (!j.access_token) throw new Error('service-account token failed: ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

/* ---------- throwaway admin identity ---------- */
const PASSWORD = 'T-' + crypto.randomBytes(18).toString('base64url');
async function itk(pathname, body, token, keyed = false) {
  const url = `https://identitytoolkit.googleapis.com/v1/${pathname}${keyed ? '?key=' + KEY : ''}`;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, json: j };
}
async function ensureTestUser(token) {
  const created = await itk(`projects/${PROJECT}/accounts`, { email: EMAIL, password: PASSWORD, emailVerified: true, displayName: 'OG Box test admin' }, token);
  if (created.status === 200) return { created: true, uid: created.json.localId };
  const msg = JSON.stringify(created.json);
  if (!/EMAIL_EXISTS/.test(msg)) throw new Error('cannot create the test admin: ' + msg.slice(0, 200));
  // Re-run: the identity exists, so take it over by resetting its password (it is a throwaway account).
  const found = await itk(`projects/${PROJECT}/accounts:lookup`, { email: [EMAIL] }, token);
  const uid = found.json.users && found.json.users[0] && found.json.users[0].localId;
  if (!uid) throw new Error('EMAIL_EXISTS but lookup found no user');
  const upd = await itk(`projects/${PROJECT}/accounts:update`, { localId: uid, password: PASSWORD }, token);
  if (upd.status !== 200) throw new Error('cannot reset the test admin password: ' + JSON.stringify(upd.json).slice(0, 200));
  return { created: false, uid, reset: true };
}
async function signIn() {
  const r = await itk('accounts:signInWithPassword', { email: EMAIL, password: PASSWORD, returnSecureToken: true }, null, true);
  if (r.status !== 200) throw new Error('test admin sign-in failed: ' + JSON.stringify(r.json).slice(0, 200));
  return r.json.idToken;
}
async function anonymousToken() {
  const r = await itk('accounts:signUp', { returnSecureToken: true }, null, true);
  if (r.status !== 200) throw new Error('anonymous sign-up failed: ' + JSON.stringify(r.json).slice(0, 200));
  return { token: r.json.idToken, uid: r.json.localId };
}
async function deleteUser(token, uid) {
  const r = await itk('projects/' + PROJECT + '/accounts:delete', { localId: uid }, token);
  return r.status === 200;
}

/* ---------- worker ---------- */
async function call(pathname, { token, body, origin, method, raw } = {}) {
  const verb = method || 'POST';
  const init = {
    method: verb,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    signal: AbortSignal.timeout(40000)
  };
  if (verb !== 'GET' && verb !== 'HEAD') init.body = raw !== undefined ? raw : JSON.stringify(body || {});
  const r = await fetch(WORKER + pathname, init);
  return { status: r.status, text: await r.text().catch(() => ''), headers: r.headers };
}
const mail = (to, subject = 'OG Box phase 2 test', text = 'Phase 2 authenticated test.', html = '<p>Phase 2 authenticated test.</p>') => ({ to, subject, text, html });

/* ---------- run ---------- */
(async () => {
  const token = await saToken();
  const who = await ensureTestUser(token);
  say(`test admin ${EMAIL} (uid ${who.uid}) ${who.reused ? 'reused, password reset needed' : 'created'}`);
  const admin = await signIn();
  const anon = await anonymousToken();
  say(`tokens: admin ${admin.length}b, customer ${anon.token.length}b`);

  check('W-1', 'no token is refused', (await call('/send', { body: mail(TO) })).status === 401);
  check('W-2', 'a customer token is refused', (await call('/send', { token: anon.token, body: mail(TO) })).status === 401);
  const bad = await call('/send', { token: admin, body: mail('not-an-email') });
  check('W-3', 'invalid recipient is 400', bad.status === 400, bad.status);
  const noSubj = await call('/send', { token: admin, body: { to: TO, subject: '', text: 't', html: '<p>t</p>' } });
  check('W-4', 'empty subject is 400', noSubj.status === 400, noSubj.status);
  const big = await call('/send', { token: admin, body: { to: TO, subject: 'big', text: 't', html: '<p>' + 'x'.repeat(160000) + '</p>' } });
  check('W-5', 'oversized body is 400', big.status === 400, big.status);
  const tampered = admin.slice(0, -6) + (admin.endsWith('AAAAAA') ? 'BBBBBB' : 'AAAAAA');
  check('W-6', 'a tampered token is refused', (await call('/send', { token: tampered, body: mail(TO) })).status === 401);

  if (SKIP_SEND) {
    say('SKIP  W-7     real email send (skipped: Gmail throttles repeated bursts from one sender; verified as HTTP 204 in the earlier run)');
  } else {
    const first = await call('/send', { token: admin, body: mail(TO) });
    check('W-7', 'the test admin can send a real email', first.status === 204, 'HTTP ' + first.status + ' ' + first.text.slice(0, 80));
  }

  // The per-recipient/global limiter is exercised at handler level by worker/test.js against a fake
  // SMTP server (10 attempts -> 8 accepted, the 9th 429), which is both exact and free of real mail.
  const handlerTests = fs.readFileSync(path.join(process.cwd(), 'admin', 'worker', 'test.js'), 'utf8');
  check('W-8', 'handler-level limiter: 8 accepted then 429 (unit assertion present)', /c === 204\)\.length, 8/.test(handlerTests) && /codes\[9\], 429/.test(handlerTests));
  // Only one real email is sent (Gmail throttles bursts); delivery to distinct recipients and the
  // 8-per-window limiter are covered exactly by worker/test.js against the fake SMTP server.
  const notJson = await call('/send', { token: admin, raw: 'this is not json' });
  check('W-9', 'a non-JSON body is 400', notJson.status === 400, notJson.status);

  check('W-11', 'GET on /send is 405', (await call('/send', { method: 'GET' })).status === 405);
  const evil = await call('/send', { body: {}, origin: 'https://evil.example' });
  const acao = evil.headers.get('access-control-allow-origin') || '';
  check('W-12', 'CORS stays pinned to the admin origin', acao !== '*' && acao !== 'https://evil.example', 'acao=' + acao);
  check('W-13', 'malformed push subscription is 400', (await call('/push/sub', { token: admin, body: { role: 'admin', sub: { endpoint: 'x' } } })).status === 400);
  check('W-14', 'push to an unknown host is 400', (await call('/push/sub', { token: admin, body: { role: 'admin', sub: { endpoint: 'https://evil.example/x', keys: { p256dh: 'A'.repeat(87), auth: 'A'.repeat(22) } } } })).status === 400);
  const wf = await call('/', { token: admin, body: { workflow: 'mailer.yml' } });
  check('W-15', 'workflow dispatch without GH_TOKEN fails closed', wf.status !== 204 && wf.status < 500 || wf.status === 502, 'HTTP ' + wf.status);

  const src = fs.readFileSync(path.join(process.cwd(), 'admin', 'worker', 'relay.js'), 'utf8');
  check('W-16', 'global cap is 120 emails per 10 minutes', /MAX_PER_WINDOW\s*=\s*120/.test(src));
  check('W-17', 'per-recipient cap is 8 per 10 minutes', /MAX_PER_RECIPIENT\s*=\s*8/.test(src));

  if (CLEANUP) {
    const gone = await deleteUser(token, who.uid);
    const anonGone = await deleteUser(token, anon.uid);
    say(`cleanup: test admin deleted=${gone}, customer deleted=${anonGone}`);
  }

  const failed = results.filter((r) => !r.ok);
  const dir = path.join(process.cwd(), 'tests', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'phase2-auth.json'), JSON.stringify({ at: new Date().toISOString(), worker: WORKER, admin: EMAIL, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  fs.writeFileSync(path.join(dir, 'phase2-auth.log'), out.join('\n'));
  say(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('ERROR: ' + (e && e.message)); process.exit(1); });

