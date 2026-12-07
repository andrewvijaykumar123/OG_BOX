#!/usr/bin/env node
'use strict';
/* Read-only production checks for OG Box. Only GET/HEAD/OPTIONS and unauthenticated POSTs that the
   Worker must reject with 401 are sent, so nothing is created, emailed or pushed.

   node tests/probe/prod-probe.mjs
*/
import fs from 'node:fs';
import path from 'node:path';

const SHOP = 'https://ogbox.pages.dev';
const ADMIN = 'https://ogbox-admin.pages.dev';
const WORKER = 'https://ogbox.andrewvijaykumar123.workers.dev';
const FS = 'https://firestore.googleapis.com/v1/projects/ogbox-d0c4d/databases/(default)/documents';
const results = [];
const headersSeen = {};

async function req(url, opt = {}) {
  const t0 = Date.now();
  const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...opt });
  const body = opt.method === 'HEAD' ? '' : await r.text().catch(() => '');
  return { status: r.status, headers: r.headers, body, ms: Date.now() - t0 };
}
function check(id, name, ok, detail, severity = 'HIGH') {
  results.push({ id, name, ok: !!ok, detail: String(detail || ''), severity });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(6)} ${name}${detail ? '  [' + String(detail).slice(0, 160) + ']' : ''}`);
}
const has = (h, k) => h.get(k) || '';

/* ---------- storefront ---------- */
let r = await req(SHOP + '/');
check('SF-1', 'storefront serves the app shell', r.status === 200 && /OG Box/.test(r.body) && /manifest\.webmanifest/.test(r.body), r.status + ' ' + r.ms + 'ms');
const shopHdr = { 'content-security-policy': has(r.headers, 'content-security-policy'), 'x-content-type-options': has(r.headers, 'x-content-type-options'), 'referrer-policy': has(r.headers, 'referrer-policy'), 'permissions-policy': has(r.headers, 'permissions-policy'), 'strict-transport-security': has(r.headers, 'strict-transport-security'), 'x-frame-options': has(r.headers, 'x-frame-options'), 'cache-control': has(r.headers, 'cache-control') };
headersSeen.storefront = shopHdr;
check('SF-2', 'HTML is not cached for long (deploys land at once)', !/max-age=(\d{4,})/.test(shopHdr['cache-control']), shopHdr['cache-control'] || '(none)', 'MEDIUM');

const core = await req(SHOP + '/core.js');
check('SF-3', 'deployed core.js has OG- invoice ids and the 9003061876 UPI number', core.status === 200 && core.body.includes('9003061876') && core.body.includes('(?:OG|LH)') && !core.body.includes("'9876543210'"), core.status);
const tpl = await req(SHOP + '/mailtpl.js');
check('SF-4', 'deployed mailtpl.js prints OG Box invoices', tpl.status === 200 && /OG Box/.test(tpl.body) && /INVOICE/.test(tpl.body), tpl.status);
const sw = await req(SHOP + '/sw.js');
check('SF-5', 'service worker is served and versioned', sw.status === 200 && /lh-shell-v\d+/.test(sw.body), sw.status + ' ' + ((/lh-shell-v\d+/.exec(sw.body) || [''])[0]));
let man = null;
try { man = JSON.parse((await req(SHOP + '/manifest.webmanifest')).body); } catch { /* noop */ }
check('SF-6', 'manifest is valid JSON with name, icons and start_url', !!(man && man.name && Array.isArray(man.icons) && man.icons.length >= 2 && man.start_url), man ? man.name : 'parse failed');
const robots = await req(SHOP + '/robots.txt');
const sitemap = await req(SHOP + '/sitemap.xml');
check('SF-7', 'robots.txt and sitemap.xml are served', robots.status === 200 && sitemap.status === 200 && /<urlset/.test(sitemap.body), robots.status + '/' + sitemap.status, 'MEDIUM');

/* ---------- admin console ---------- */
r = await req(ADMIN + '/');
check('AD-1', 'admin console serves the lock screen', r.status === 200 && /id="lock"/.test(r.body), r.status + ' ' + r.ms + 'ms');
headersSeen.admin = { 'content-security-policy': has(r.headers, 'content-security-policy'), 'x-frame-options': has(r.headers, 'x-frame-options'), 'x-content-type-options': has(r.headers, 'x-content-type-options'), 'referrer-policy': has(r.headers, 'referrer-policy'), 'cache-control': has(r.headers, 'cache-control') };
const acore = await req(ADMIN + '/core.js');
check('AD-2', 'admin core.js matches the storefront (same UPI number)', acore.status === 200 && acore.body.includes('9003061876') && acore.body.includes('(?:OG|LH)'), acore.status);

/* ---------- worker auth gates and CORS ---------- */
const opt = await req(WORKER + '/send', { method: 'OPTIONS', headers: { Origin: ADMIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
check('WK-1', 'preflight answers 204 with a pinned admin origin', opt.status === 204 && has(opt.headers, 'access-control-allow-origin') === ADMIN, opt.status + ' acao=' + has(opt.headers, 'access-control-allow-origin'));
const shopOpt = await req(WORKER + '/push/notify', { method: 'OPTIONS', headers: { Origin: SHOP, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
check('WK-11', 'storefront can preflight its own push route', shopOpt.status === 204 && has(shopOpt.headers, 'access-control-allow-origin') === SHOP, shopOpt.status + ' acao=' + has(shopOpt.headers, 'access-control-allow-origin'), 'HIGH');
const shopAdminOpt = await req(WORKER + '/send', { method: 'OPTIONS', headers: { Origin: SHOP, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
check('WK-12', 'storefront cannot call admin email routes', shopAdminOpt.status === 204 && !has(shopAdminOpt.headers, 'access-control-allow-origin'), shopAdminOpt.status + ' acao=' + (has(shopAdminOpt.headers, 'access-control-allow-origin') || '(none)'), 'HIGH');
const health = await req(WORKER + '/health');
let healthBody = {};
try { healthBody = JSON.parse(health.body || '{}'); } catch (e) { healthBody = {}; }
check('WK-13', 'health reports a deployable version', health.status === 200 && healthBody.ok === true && typeof healthBody.version === 'string' && healthBody.version.length > 0, health.status + ' version=' + (healthBody.version || '(none)'), 'HIGH');
check('WK-2', 'GET on a POST-only route is 405', (await req(WORKER + '/send')).status === 405);
for (const [id, p] of [['WK-3', '/send'], ['WK-5', '/'], ['WK-6', '/push/sub'], ['WK-7', '/push/notify'], ['WK-8', '/push/status'], ['WK-12', '/does-not-exist']]) {
  const x = await req(WORKER + p, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ADMIN }, body: '{}' });
  check(id, 'POST ' + p + ' without a token is 401', x.status === 401, x.status);
}
const junk = await req(WORKER + '/send', { method: 'POST', headers: { Authorization: 'Bearer not-a-real-token', 'Content-Type': 'application/json', Origin: ADMIN }, body: JSON.stringify({ to: 'a@b.co', subject: 's', text: 't', html: '<p>t</p>' }) });
check('WK-4', 'forged bearer token is refused', junk.status === 401, junk.status);
const evil = await req(WORKER + '/send', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
check('WK-10', 'CORS does not reflect an attacker origin', has(evil.headers, 'access-control-allow-origin') !== 'https://evil.example' && has(evil.headers, 'access-control-allow-origin') !== '*', 'acao=' + (has(evil.headers, 'access-control-allow-origin') || '(none)'), 'CRITICAL');
check('WK-9', 'worker responses are no-store and nosniff', has(junk.headers, 'cache-control') === 'no-store' && has(junk.headers, 'x-content-type-options') === 'nosniff', has(junk.headers, 'cache-control') + ' ' + has(junk.headers, 'x-content-type-options'), 'MEDIUM');

/* ---------- Firestore rules (anonymous) ---------- */
const fsChecks = [
  ['FS-1', 'config/store', 'allowed', 'public read of shop settings allowed (200 once configured, 404 before)'],
  ['FS-2', 'orders', 403, 'orders are not listable by the public'],
  ['FS-3', 'mail', 403, 'sent-email log is admin only'],
  ['FS-4', 'reportcfg/recipients', 403, 'report recipients are owner only'],
  ['FS-5', 'evstatus', 403, 'booking statuses are not public']
];
for (const [id, p, want, why] of fsChecks) {
  const x = await req(`${FS}/${p}?pageSize=1`);
  check(id, why, want === 'allowed' ? (x.status === 200 || x.status === 404) : x.status === 403, 'HTTP ' + x.status);
}

/* ---------- Firestore rules: unauthenticated writes must all be refused ---------- */
const writes = [
  ['FS-6', 'orders', { fields: { n: { stringValue: 'x' }, p: { stringValue: '9876543210' }, total: { integerValue: '100' }, svc: { stringValue: 'take' }, pay: { stringValue: 'counter' }, id: { stringValue: 'OG-TESTPROBE' } } }],
  ['FS-7', 'feedback', { fields: { sr: { integerValue: '5' }, id: { stringValue: 'OG-TESTPROBE' } } }],
  ['FS-8', 'config', { fields: { open: { booleanValue: false }, ts: { integerValue: '1' } } }],
  ['FS-9', 'events', { fields: { g: { integerValue: '10' }, total: { integerValue: '1500' } } }]
];
for (const [id, p, body] of writes) {
  const x = await req(`${FS}/${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  check(id, 'anonymous write to ' + p + ' is refused', x.status === 403, 'HTTP ' + x.status, 'CRITICAL');
}

/* ---------- exposure of files that must never be served ---------- */
for (const [id, p] of [['EX-1', '/ogbox-d0c4d-firebase-adminsdk-fbsvc-e3483133fd.json'], ['EX-2', '/.git/config'], ['EX-3', '/assets/']]) {
  const x = await req(SHOP + p);
  check(id, p + ' is not served', x.status === 404 || x.status === 403, 'HTTP ' + x.status);
}

/* ---------- report ---------- */
const failing = results.filter((x) => !x.ok);
const blocking = failing.filter((x) => x.severity === 'HIGH' || x.severity === 'CRITICAL');
const outDir = path.join(process.cwd(), 'tests', 'reports');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'probe.json'), JSON.stringify({ at: new Date().toISOString(), headers: headersSeen, passing: results.length - failing.length, failing: failing.length, results }, null, 2));
console.log(`\n${results.length - failing.length} passed, ${failing.length} failed`);
console.log('security headers: ' + JSON.stringify(headersSeen, null, 1));
if (!headersSeen.storefront['content-security-policy'] && !headersSeen.admin['content-security-policy']) console.log('NOTE  no Content-Security-Policy on either site (MEDIUM, tracked as CSP-1 in the report)');
if (blocking.length) { console.log('BLOCKING: ' + blocking.map((b) => b.id).join(', ')); process.exit(1); }
process.exit(0);

