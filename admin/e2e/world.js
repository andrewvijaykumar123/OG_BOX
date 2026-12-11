'use strict';
/* End-to-end test world: serves both apps, replaces Firebase with an in-process fake Firestore (rules-lite, live snapshots),
   fakes the Cloudflare relay (records every email) and drives Microsoft Edge through Playwright.
   It exercises the apps' own logic; it cannot prove the real firestore.rules or real SMTP delivery. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { loadCore } = require('../mailer/lib');

function loadPlaywright() {
  try { return require('playwright-core'); } catch (e) { /* fall through */ }
  return require(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', 'playwright-core'));
}

const ADMIN_UID = '4FSqW048fSdUFMQZJ1OJVp7GLob2';
const ADMIN2_UID = 'Sa0bXzyAK6fGrOioIg7x9qizB792';
const ADMIN2_EMAIL = 'ogboxadmin@ogbox.invalid';
const ADMIN2_PASSWORD = 'second-admin-test';
const ADMIN_EMAIL = 'admin@ogbox.test';
const ADMIN_PASSWORD = 'correct-horse-battery';
const OWNER_PASSWORD = 'owner-test-pw';
const OWNER_TOKEN = 'fake-owner-token';
const RELAY_HOST = 'ogbox.andrewvijaykumar123.workers.dev';
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpeg': 'image/jpeg', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };

class Db {
  constructor(LH) { this.LH = LH; this.docs = new Map(); this.listeners = new Map(); this.anon = 0; this.latency = 40; this.writes = []; }

  val(v) { return v && typeof v === 'object' && v.__ts !== undefined ? v.__ts : v; }
  cfg() { return this.docs.get('config/store') || {}; }

  validOrder(d, id, uid) {
    const menu = this.docs.get('config/menu');
    if (menu) this.LH.applyMenu(menu);
    const it = (Array.isArray(d.it) ? d.it : []).map((s) => { const i = String(s).lastIndexOf(':'); return [String(s).slice(0, i), Number(String(s).slice(i + 1))]; });
    const o = this.LH.validateOrder({ id: d.id, ts: Date.now(), n: d.n, p: d.p, em: d.em, nt: d.nt, pay: d.pay, svc: d.svc, tbl: d.tbl, addr: d.addr, lat: d.lat, lng: d.lng, otp: d.otp, it });
    if (!o || d.id !== id || d.uid !== uid || !d.at || !d.at.__serverTs || o.total !== d.total) return false;
    // The delivery code is optional, 4 digits, delivery orders only; noOtpRules simulates rules published before the feature existed.
    if ('otp' in d && (this.noOtpRules || d.svc !== 'deliver' || !/^[0-9]{4}$/.test(String(d.otp)))) return false;
    if (d.svc === 'deliver' && (!this.cfg().del || o.fee !== d.fee)) return false;
    return true;
  }

  // Mirrors validCounterOrder() in firestore.rules, written independently of core.js.
  validCounterOrder(d, id, uid) {
    const allow = ['id', 'n', 'p', 'em', 'nt', 'it', 'total', 'pay', 'svc', 'tbl', 'uid', 'at', 'src', 'bn', 'pm', 'disc', 'gr', 'gx', 'gs', 'tn'];
    const need = ['id', 'n', 'p', 'it', 'total', 'pay', 'svc', 'uid', 'at', 'src', 'bn', 'pm', 'disc'];
    if (!Object.keys(d).every((k) => allow.includes(k)) || !need.every((k) => k in d)) return false;
    return d.id === id && d.uid === uid && !!d.at && !!d.at.__serverTs && d.src === 'counter'
      && typeof d.n === 'string' && d.n.length > 0 && d.n.length <= 40 && typeof d.p === 'string' && /^[+0-9]{0,16}$/.test(d.p)
      && Array.isArray(d.it) && d.it.length >= 1 && d.it.length <= 60
      && Number.isInteger(d.total) && d.total > 0 && d.total <= 100000 && ['dine', 'take'].includes(d.svc) && ['cash', 'upi', 'card'].includes(d.pm)
      && d.pay === (d.pm === 'upi' ? 'upi' : 'counter') && typeof d.bn === 'string' && d.bn.length >= 1 && d.bn.length <= 20
      && Number.isInteger(d.disc) && d.disc >= 0 && d.disc <= 100000
      && (!('gr' in d) || (typeof d.gr === 'number' && d.gr > 0 && d.gr <= 28 && typeof d.gx === 'boolean' && typeof d.gs === 'string' && d.gs.length <= 15))
      && (!('tn' in d) || (Number.isInteger(d.tn) && d.tn >= d.total && d.tn <= 1000000));
  }

  // Mirrors validFeedback() in firestore.rules: the caller's own, completed order; one rating 1-5; optional short comment.
  validFeedback(d, id, uid) {
    const order = this.docs.get(`orders/${id}`);
    const st = this.docs.get(`status/${id}`);
    if (!order || !st || st.s !== 'completed') return false;
    const keys = Object.keys(d);
    if (keys.some((k) => !['id', 'uid', 'at', 'n', 'svc', 'sr', 'ir', 'c'].includes(k)) || !['id', 'uid', 'at', 'n', 'svc', 'sr', 'ir'].every((k) => k in d)) return false;
    if (d.id !== id || d.uid !== uid || d.uid !== order.uid || !d.at || !d.at.__serverTs || d.n !== order.n || d.svc !== order.svc) return false;
    if (!Number.isInteger(d.sr) || d.sr < 1 || d.sr > 5 || !Array.isArray(d.ir) || d.ir.length > 60) return false;
    return !('c' in d) || (typeof d.c === 'string' && d.c.length <= 300 && !/[<>]/.test(d.c));
  }

  // Mirrors validEvent() in firestore.rules, written independently of core.js so that a drift between the two is caught.
  validEvent(d, id, uid) {
    const all = ['id', 'uid', 'at', 'n', 'p', 'ty', 'g', 'd', 'st', 'h', 'dec', 'nt', 'total'];
    if (Object.keys(d).some((k) => !all.includes(k)) || !all.filter((k) => k !== 'nt').every((k) => k in d)) return false;
    const isInt = Number.isInteger;
    if (d.id !== id || d.uid !== uid || !d.at || !d.at.__serverTs) return false;
    if (typeof d.n !== 'string' || !d.n.length || d.n.length > 40 || /[<>]/.test(d.n)) return false;
    if (typeof d.p !== 'string' || !/^[+0-9]{10,16}$/.test(d.p)) return false;
    if (!['bday', 'anniv', 'success', 'together', 'shower', 'corp', 'other'].includes(d.ty)) return false;
    if (!isInt(d.g) || d.g < 1 || d.g > 100) return false;
    if (typeof d.d !== 'string' || !/^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/.test(d.d)) return false;
    if (!isInt(d.st) || d.st < 480 || d.st > 1380 || d.st % 30 !== 0) return false;
    if (!isInt(d.h) || d.h < 1 || d.h > 12 || d.st + 60 * d.h > 1440) return false;
    if (typeof d.dec !== 'boolean' || !isInt(d.total) || d.total !== 1000 * d.h + 500 + (d.dec ? 500 : 0)) return false;
    return !('nt' in d) || (typeof d.nt === 'string' && d.nt.length <= 200 && !/[<>]/.test(d.nt));
  }

  eventsOn() { const c = this.docs.get('config/events'); return !!c && c.on === true; }
  perksOn(kind) { const c = this.docs.get('config/perks'); return !!c && c[kind] === true; }

  // Mirrors validParking() in firestore.rules, written independently of core.js so a drift is caught.
  validParking(d, id, uid) {
    const all = ['id', 'uid', 'at', 'n', 'p', 'veh'];
    if (Object.keys(d).some((k) => !all.includes(k)) || !['id', 'uid', 'at', 'n', 'p'].every((k) => k in d)) return false;
    if (d.id !== id || d.uid !== uid || !d.at || !d.at.__serverTs) return false;
    if (typeof d.n !== 'string' || !d.n.length || d.n.length > 40 || /[<>]/.test(d.n)) return false;
    if (typeof d.p !== 'string' || !/^[+0-9]{10,16}$/.test(d.p)) return false;
    return !('veh' in d) || (typeof d.veh === 'string' && d.veh.length <= 16 && !/[<>]/.test(d.veh));
  }

  // Mirrors validKids() in firestore.rules.
  validKids(d, id, uid) {
    const all = ['id', 'uid', 'at', 'n', 'p', 'g', 'nt'];
    if (Object.keys(d).some((k) => !all.includes(k)) || !['id', 'uid', 'at', 'n', 'p', 'g'].every((k) => k in d)) return false;
    if (d.id !== id || d.uid !== uid || !d.at || !d.at.__serverTs) return false;
    if (typeof d.n !== 'string' || !d.n.length || d.n.length > 40 || /[<>]/.test(d.n)) return false;
    if (typeof d.p !== 'string' || !/^[+0-9]{10,16}$/.test(d.p)) return false;
    if (!Number.isInteger(d.g) || d.g < 1 || d.g > 6) return false;
    return !('nt' in d) || (typeof d.nt === 'string' && d.nt.length <= 80 && !/[<>]/.test(d.nt));
  }

  /* Mirrors cancelOk() and the status create/update rules: own order, 5 minutes (+5 s) after it was placed, still pending or accepted. */
  validCancel(op, id, uid, d) {
    const order = this.docs.get(`orders/${id}`);
    if (!order || !uid || order.uid !== uid || !(Date.now() < this.val(order.at) + 305000)) return false;
    if (Object.keys(d).some((k) => !['s', 'r', 'ts', 'u'].includes(k)) || !['s', 'r', 'ts', 'u'].every((k) => k in d)) return false;
    if (d.s !== 'rejected' || d.r !== 'Cancelled by customer' || !Number.isInteger(d.ts) || !Number.isInteger(d.u)) return false;
    return op === 'create' || ['pending', 'accepted'].includes((this.docs.get(`status/${id}`) || {}).s || 'pending');
  }

  allowed(op, p, uid, data) {
    const [col, id] = p.split('/');
    if (this.noMailRules && (col === 'mail' || col === 'mailq')) return false; // simulates firestore.rules not yet republished
    if (this.noFeedbackRules && col === 'feedback') return false;
    if (this.noEventRules && col === 'events' && op === 'create') return false;
    const admin = uid === ADMIN_UID || uid === ADMIN2_UID;
    const signedIn = !!uid;
    if (col === 'events') {
      if (op === 'create') return signedIn && this.eventsOn() && /^EV-[A-Z0-9]{6,10}$/.test(id) && this.validEvent(data, id, uid);
      return admin || (op === 'get' && signedIn && (this.docs.get(p) || {}).uid === uid);
    }
    if (col === 'evstatus') return op === 'get' ? signedIn : admin;
    if (col === 'parking') {
      if (op === 'create') return signedIn && !this.noPerkRules && this.perksOn('park') && /^PK-[A-Z0-9]{6,10}$/.test(id) && this.validParking(data, id, uid);
      return admin || (op === 'get' && signedIn && (this.docs.get(p) || {}).uid === uid);
    }
    if (col === 'kids') {
      if (op === 'create') return signedIn && !this.noPerkRules && this.perksOn('kids') && /^KD-[A-Z0-9]{6,10}$/.test(id) && this.validKids(data, id, uid);
      return admin || (op === 'get' && signedIn && (this.docs.get(p) || {}).uid === uid);
    }
    if (col === 'pstatus' || col === 'kstatus') return op === 'get' ? signedIn : admin;
    if (col === 'feedback') {
      if (op === 'create') return signedIn && /^(?:OG|LH)-[A-Z0-9]{6,10}$/.test(id) && this.validFeedback(data, id, uid);
      return admin;
    }
    if (col === 'orders') {
      if (op === 'create') return signedIn && /^(?:OG|LH)-[A-Z0-9]{6,10}$/.test(id) && ((this.cfg().open !== false && this.validOrder(data, id, uid)) || (admin && this.validCounterOrder(data, id, uid)));
      return admin || (op === 'get' && signedIn && (this.docs.get(p) || {}).uid === uid);
    }
    // Create-only bill-number claims, admin only (mirrors match /counters/{id}).
    if (col === 'counters') return op === 'create' ? admin && /^[0-9]{10}$/.test(id) && Object.keys(data).every((k) => ['k', 'at', 'by'].includes(k)) && Number.isInteger(data.k) && String(data.k) === id : (op === 'get' || op === 'list') && admin;
    if (col === 'status') return op === 'get' ? signedIn : admin || ((op === 'create' || op === 'update') && this.validCancel(op, id, uid, data));
    if (col === 'config') return op === 'get' || op === 'list' ? true : admin;
    if (col === 'mail') return admin;
    if (col === 'reportcfg') { // mirrors isOwner() and the reportcfg rules: only the owner's own sign-in, recipients doc only
      if (uid !== 'owner') return false;
      if (op === 'get' || op === 'list' || op === 'delete') return true;
      return id === 'recipients' && Object.keys(data).every((k) => ['to', 'ts', 'by'].includes(k)) && Array.isArray(data.to) && data.to.length <= 10 && Number.isInteger(data.ts);
    }
    if (col === 'mailq') return op === 'update' ? false : admin && (op !== 'create' || /^(?:OG|LH)-[A-Z0-9]{6,10}_[pcorx]$/.test(id));
    return false;
  }

  deny() { return Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); }

  write(ops, uid) {
    const now = Date.now();
    const plan = ops.map((o) => {
      const exists = this.docs.has(o.path);
      const rule = o.op === 'delete' ? 'delete' : exists ? 'update' : 'create';
      if (!this.allowed(rule, o.path, uid, o.data || {})) throw this.deny();
      return o;
    });
    const stamp = (v) => (v && v.__serverTs ? { __ts: now } : v);
    plan.forEach((o) => {
      if (o.op === 'delete') { this.docs.delete(o.path); return; }
      const data = {};
      Object.keys(o.data || {}).forEach((k) => { data[k] = stamp(o.data[k]); });
      this.docs.set(o.path, o.merge ? { ...(this.docs.get(o.path) || {}), ...data } : data);
      this.writes.push({ t: now, path: o.path, uid });
    });
    this.flush();
  }

  cmp(a, op, b) {
    if (a === undefined || a === null) return false;
    return op === '==' ? a === b : op === '>' ? a > b : op === '>=' ? a >= b : op === '<' ? a < b : op === '<=' ? a <= b : false;
  }

  run(spec) {
    if (spec.doc) { const d = this.docs.get(spec.doc); return d ? [{ path: spec.doc, data: d }] : []; }
    let rows = [...this.docs].filter(([p]) => p.startsWith(`${spec.col}/`) && p.split('/').length === 2).map(([p, data]) => ({ path: p, data }));
    const order = (spec.cons || []).find((c) => c.kind === 'order');
    (spec.cons || []).filter((c) => c.kind === 'where').forEach((c) => { rows = rows.filter((r) => this.cmp(this.val(r.data[c.f]), c.op, c.v)); });
    if (order) {
      rows = rows.filter((r) => r.data[order.f] !== undefined);
      rows.sort((a, b) => (this.val(a.data[order.f]) > this.val(b.data[order.f]) ? 1 : -1) * (order.dir === 'desc' ? -1 : 1));
    }
    const lim = (spec.cons || []).find((c) => c.kind === 'limit');
    return lim ? rows.slice(0, lim.n) : rows;
  }

  readOp(spec) { return spec.doc ? 'get' : 'list'; }

  push(l, msg) {
    const send = () => l.page.evaluate(([id, m]) => window.__fbPush && window.__fbPush(id, m), [l.id, msg]).catch(() => {});
    setTimeout(send, this.latency);
  }

  flush() {
    this.listeners.forEach((l) => {
      const rows = this.run(l.spec);
      const cur = new Map(rows.map((r) => [r.path, JSON.stringify(r.data)]));
      const changes = [];
      cur.forEach((j, p) => { if (!l.last.has(p)) changes.push({ type: 'added', path: p }); else if (l.last.get(p) !== j) changes.push({ type: 'modified', path: p }); });
      l.last.forEach((j, p) => { if (!cur.has(p)) changes.push({ type: 'removed', path: p }); });
      if (!changes.length && !l.first) return;
      l.first = false; l.last = cur;
      this.push(l, { docs: rows, changes });
    });
  }

  handle(page, op, a) {
    try {
      if (op === 'signin') {
        if (a.anon) return { uid: `anon-${++this.anon}` };
        if (a.email === ADMIN_EMAIL && a.password === ADMIN_PASSWORD) return { uid: ADMIN_UID };
        if (a.email === ADMIN2_EMAIL && a.password === ADMIN2_PASSWORD) return { uid: ADMIN2_UID };
        if (a.email === 'andrewvijaykumar123@gmail.com' && a.password === OWNER_PASSWORD) return { uid: ADMIN_UID };
        return { err: { code: 'auth/invalid-credential', message: 'bad credentials' } };
      }
      if (op === 'set') { this.write([{ op: 'set', path: a.path, data: a.data, merge: a.merge }], a.uid); return {}; }
      if (op === 'batch') { this.write(a.ops, a.uid); return {}; }
      if (op === 'get') {
        if (!this.allowed(this.readOp(a.spec), a.spec.doc || `${a.spec.col}/x`, a.uid, {})) throw this.deny();
        return { docs: this.run(a.spec) };
      }
      if (op === 'listen') {
        const l = { page, id: a.id, spec: a.spec, uid: a.uid, last: new Map(), first: true };
        this.listeners.set(`${page.__lhid}:${a.id}`, l);
        if (!this.allowed(this.readOp(a.spec), a.spec.doc || `${a.spec.col}/x`, a.uid, {})) { this.push(l, { err: { code: 'permission-denied', message: 'Missing or insufficient permissions.' } }); return {}; }
        this.flush();
        return {};
      }
      if (op === 'unlisten') { this.listeners.delete(`${page.__lhid}:${a.id}`); return {}; }
    } catch (e) { return { err: { code: e.code || 'internal', message: e.message } }; }
    return {};
  }
}

async function createWorld({ shopDir, adminDir, port = 8130, headed = false } = {}) {
  const LH = loadCore();
  const db = new Db(LH);
  const pwLib = loadPlaywright();
  const ENGINE = process.env.E2E_ENGINE || 'chromium'; // chromium | webkit | firefox
  const launchBrowser = () => (ENGINE === 'chromium' ? pwLib.chromium.launch({ channel: 'msedge', headless: !headed }) : pwLib[ENGINE].launch({ headless: !headed }));
  const world = {
    LH, db, port, emails: [], dispatches: [], ownerChecks: [], restCalls: [], errors: [], pages: [], origin: `http://127.0.0.1:${port}`,
    relay: { mode: 'ok', smtpMs: 600 }, // ok | unset (501) | old (400) | down (network error)
    pushCalls: [], // every /push/* request the pages make to the relay
    t0: Date.now()
  };
  const dirs = { shop: shopDir, admin: adminDir };
  const server = http.createServer((q, r) => {
    const url = decodeURIComponent(q.url.split('?')[0]);
    const m = /^\/(shop|admin)(\/.*)?$/.exec(url);
    if (!m) { r.writeHead(404); return r.end(); }
    let rel = m[2] || '/';
    if (rel.endsWith('/')) rel += 'index.html';
    const file = rel === '/fb.js' ? path.join(__dirname, 'fake-fb.js') : path.join(dirs[m[1]], rel);
    if (!file.startsWith(dirs[m[1]]) && rel !== '/fb.js') { r.writeHead(403); return r.end(); }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    // WebKit upgrades even 127.0.0.1 to https under this CSP directive; strip it for the local test server only.
    if (ENGINE === 'webkit' && path.extname(file) === '.html') return r.end(fs.readFileSync(file, 'utf8').replace(/upgrade-insecure-requests;?\s*/g, ''));
    fs.createReadStream(file).pipe(r);
  }).listen(port, '127.0.0.1');

  let browser = await launchBrowser();
  let pageSeq = 0;

  /* The suite closes whole contexts to simulate a device going away. On a loaded machine Edge can
     detach entirely, which used to abort the run (TargetClosedError). Re-launch on demand instead. */
  async function ensureBrowser() {
    if (browser && browser.isConnected()) return browser;
    try { await browser.close(); } catch (e) { /* already gone */ }
    browser = await launchBrowser();
    return browser;
  }

  async function relayRoute(route) {
    const req = route.request();
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (world.relay.mode === 'down') return route.abort('failed');
    const rpath = new URL(req.url()).pathname.replace(/^\/relay(?=\/|$)/, '') || '/';
    if (rpath.startsWith('/push/')) {
      world.pushCalls.push({ t: Date.now(), path: rpath, admin: (req.headers().authorization || '') === `Bearer fake-token-${ADMIN_UID}`, body: req.postDataJSON() || {} });
      return route.fulfill({ status: 204, headers: cors });
    }
    const auth = req.headers().authorization || '';
    if (auth !== `Bearer fake-token-${ADMIN_UID}`) return route.fulfill({ status: 401, headers: cors, body: 'Unauthorized' });
    const body = req.postDataJSON() || {};
    if (rpath === '/send') {
      if (world.relay.mode === 'old') return route.fulfill({ status: 400, headers: cors, body: 'Unknown workflow' });
      if (world.relay.mode === 'unset') return route.fulfill({ status: 501, headers: cors, body: 'Email sending is not configured on the relay' });
      const recv = Date.now();
      await new Promise((r) => setTimeout(r, world.relay.smtpMs));
      world.emails.push({ t: Date.now(), recv, to: body.to, subject: body.subject, text: body.text, html: body.html });
      return route.fulfill({ status: 204, headers: cors });
    }
    world.dispatches.push({ t: Date.now(), workflow: body.workflow });
    return route.fulfill({ status: 204, headers: cors });
  }

  async function ownerCheckRoute(route) {
    const b = route.request().postDataJSON() || {};
    world.ownerChecks.push(b.email);
    const ok = b.email === 'andrewvijaykumar123@gmail.com' && b.password === OWNER_PASSWORD;
    return route.fulfill({ status: ok ? 200 : 400, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(ok ? { localId: 'owner', idToken: OWNER_TOKEN } : { error: { message: 'INVALID_LOGIN_CREDENTIALS' } }) });
  }

  /* Firestore REST for owner-token paths (reportcfg/recipients, config/store clr/wipe, collection listing and :commit). Rules are enforced by Db.allowed. */
  async function firestoreRoute(route) {
    const req = route.request();
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, PATCH, POST, OPTIONS' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const pathname = new URL(req.url()).pathname;
    const auth = req.headers().authorization || '';
    const uid = auth === `Bearer ${OWNER_TOKEN}` ? 'owner' : auth === `Bearer fake-token-${ADMIN_UID}` ? ADMIN_UID : null;
    const deny = () => route.fulfill({ status: 403, contentType: 'application/json', headers: cors, body: JSON.stringify({ error: { status: 'PERMISSION_DENIED' } }) });

    if (req.method() === 'POST' && /\/documents:commit$/.test(pathname)) {
      if (uid !== 'owner') return deny();
      const writes = (req.postDataJSON() || {}).writes || [];
      writes.forEach((w) => {
        if (w.delete) {
          const p = String(w.delete).split('/documents/')[1];
          if (p) db.docs.delete(p);
        }
      });
      db.flush();
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{}' });
    }

    const colMatch = /\/documents\/([A-Za-z0-9_-]+)$/.exec(pathname);
    if (req.method() === 'GET' && colMatch) {
      if (uid !== 'owner') return deny();
      const prefix = `${colMatch[1]}/`;
      const documents = [...db.docs.keys()]
        .filter((p) => p.startsWith(prefix) && p.split('/').length === 2)
        .map((p) => ({ name: `projects/p/databases/(default)/documents/${p}` }));
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ documents }) });
    }

    const storeMatch = /\/documents\/(config\/store)$/.exec(pathname);
    if (req.method() === 'PATCH' && storeMatch) {
      if (uid !== 'owner') return deny();
      const f = (req.postDataJSON() || {}).fields || {};
      const cur = db.docs.get('config/store') || {};
      const next = { ...cur };
      if (f.clr && 'integerValue' in f.clr) next.clr = Number(f.clr.integerValue);
      if (f.wipe && 'integerValue' in f.wipe) next.wipe = Number(f.wipe.integerValue);
      db.docs.set('config/store', next);
      db.flush();
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{}' });
    }

    const m = /\/documents\/(reportcfg\/[A-Za-z0-9_-]+)$/.exec(pathname);
    if (!m) return route.fulfill({ status: 404, headers: cors, body: '{}' });
    world.restCalls.push({ method: req.method(), path: m[1], uid });
    if (req.method() === 'GET') {
      if (!db.allowed('get', m[1], uid, {})) return deny();
      const d = db.docs.get(m[1]);
      if (!d) return route.fulfill({ status: 404, contentType: 'application/json', headers: cors, body: '{}' });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ fields: { to: { arrayValue: d.to.length ? { values: d.to.map((s) => ({ stringValue: s })) } : {} }, ts: { integerValue: String(d.ts) }, by: { stringValue: d.by } } }) });
    }
    const f = (req.postDataJSON() || {}).fields || {};
    const data = {};
    Object.keys(f).forEach((k) => {
      const v = f[k];
      data[k] = k === 'to' ? ((v.arrayValue && v.arrayValue.values) || []).map((x) => x.stringValue) : 'integerValue' in v ? Number(v.integerValue) : v.stringValue;
    });
    if (!db.allowed(db.docs.has(m[1]) ? 'update' : 'create', m[1], uid, data)) return deny();
    db.docs.set(m[1], data);
    return route.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: '{}' });
  }

  /* kind: 'shop' | 'admin'. Each page gets its own browser context, like a separate phone. */
  async function open(kind, opts = {}) {
    await ensureBrowser();
    let ctx;
    try {
      ctx = await browser.newContext({
        viewport: opts.viewport || { width: 390, height: 844 }, hasTouch: !!opts.mobile, isMobile: !!opts.mobile && ENGINE !== 'firefox',
        geolocation: opts.geo, permissions: opts.geo ? ['geolocation'] : [], serviceWorkers: 'block', acceptDownloads: true
      });
    } catch (e) {
      if (!/Target page, context or browser has been closed|Target closed/i.test(String(e && e.message))) throw e;
      browser = await launchBrowser();
      ctx = await browser.newContext({
        viewport: opts.viewport || { width: 390, height: 844 }, hasTouch: !!opts.mobile, isMobile: !!opts.mobile && ENGINE !== 'firefox',
        geolocation: opts.geo, permissions: opts.geo ? ['geolocation'] : [], serviceWorkers: 'block', acceptDownloads: true
      });
    }
    if (opts.init) await ctx.addInitScript(opts.init);
    await ctx.exposeBinding('__fbCall', ({ page }, op, a) => db.handle(page, op, a));
    await ctx.route((u) => u.hostname === '127.0.0.1' && (u.pathname === '/relay' || u.pathname.startsWith('/relay/')), relayRoute);
    await ctx.route((u) => u.hostname !== '127.0.0.1', (route) => {
      const host = new URL(route.request().url()).hostname;
      if (host === RELAY_HOST) return relayRoute(route);
      if (host === 'identitytoolkit.googleapis.com') return route.request().method() === 'OPTIONS' ? route.fulfill({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type' } }) : ownerCheckRoute(route);
      if (host === 'firestore.googleapis.com') return firestoreRoute(route);
      return route.abort();
    });
    const page = await ctx.newPage();
    page.__lhid = ++pageSeq;
    page.setDefaultTimeout(8000);
    const errs = [];
    const note = (m) => { errs.push(m); world.errors.push(m); };
    page.on('pageerror', (e) => note(`PAGE ${kind}: ${e.message.slice(0, 200)}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|net::|ERR_BLOCKED/.test(m.text())) note(`CONSOLE ${kind}: ${m.text().slice(0, 200)}`); });
    page.on('dialog', (d) => d.dismiss().catch(() => {}));
    const handle = { ctx, page, errs, kind };
    world.pages.push(handle);
    if (opts.url !== false) await page.goto(`${world.origin}/${kind}/`, { waitUntil: 'domcontentloaded' });
    return handle;
  }

  async function login(h, email = ADMIN_EMAIL, password = ADMIN_PASSWORD) {
    const p = h.page;
    await p.waitForSelector('#lock:not([hidden]), #app:not([hidden])');
    if (await p.locator('#app:not([hidden])').count()) return true;
    await p.fill('#email', email);
    await p.fill('#pw', password);
    await p.click('#loginBtn');
    await p.waitForSelector('#app:not([hidden]), #lockMsg:not(:empty)');
    return (await p.locator('#app:not([hidden])').count()) > 0;
  }

  async function close() {
    for (const h of world.pages) { try { await h.ctx.close(); } catch (e) { /* already gone */ } }
    try { await browser.close(); } catch (e) { /* already gone */ }
    server.close();
  }

  Object.assign(world, { open, login, close, ADMIN_UID, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN2_PASSWORD, OWNER_PASSWORD });
  return world;
}

module.exports = { createWorld, ADMIN_EMAIL, ADMIN_PASSWORD, ADMIN_UID };
