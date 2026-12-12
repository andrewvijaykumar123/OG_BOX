/* Coupons for the OG Box relay Worker. The Worker is the only authority: it prices the order from the live menu, checks the coupon and
   writes the order, the redemption and the usage counters in one atomic Firestore commit, using a service account (secret FB_SA_JSON).
   Customers can never write cp / disc themselves (firestore.rules refuses those fields on their orders).
     POST /coupon/check    any signed-in user: what would this coupon give on this cart? (no writes)
     POST /order           any signed-in user: place an online order with an optional coupon (the Worker writes the order)
     POST /coupon/claim    admin: reserve a coupon for a counter bill; the console then writes the bill with the returned discount
     POST /coupon/release  customer (own order) or admin: give a coupon use back after the order was rejected, cancelled or never written
   Firestore: coupons/{CODE} (owner-managed), redemptions/{orderId}, couponUse/{CODE}_{phoneHash} (Worker only). */
import { BASE_PRICES } from './baseprices.js';

const PROJECT_ID = 'ogbox-d0c4d';
const DB = `projects/${PROJECT_ID}/databases/(default)`;
const FS_URL = `https://firestore.googleapis.com/v1/${DB}/documents`;
const CODE_RE = /^[A-Z0-9]{4,16}$/;
const ORDER_ID_RE = /^(?:OG|LH)-[A-Z0-9]{6,10}$/;
const EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const MAX_TOTAL = 100000;
const SHOP = { lat: 12.890399143749113, lng: 80.17425983123947 };
const enc = new TextEncoder();

/* ---------- Firestore REST value helpers ---------- */
export const toFs = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
};
export const fromFs = (v) => {
  if (!v) return undefined;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
  return null;
};
const decode = (doc) => (doc ? { data: Object.fromEntries(Object.entries(doc.fields || {}).map(([k, x]) => [k, fromFs(x)])), updateTime: doc.updateTime } : null);

/* Write builders. `cur` is the updateTime the document had when read (or undefined: it must not exist yet). */
const docName = (path) => `${DB}/documents/${path}`;
const fieldsOf = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toFs(v)]));
const wCreate = (path, data, timeField) => ({
  update: { name: docName(path), fields: fieldsOf(data) },
  currentDocument: { exists: false },
  ...(timeField ? { updateTransforms: [{ fieldPath: timeField, setToServerValue: 'REQUEST_TIME' }] } : {})
});
const wBump = (path, field, by, cur) => ({
  update: { name: docName(path) }, updateMask: { fieldPaths: [] },
  updateTransforms: [{ fieldPath: field, increment: { integerValue: String(by) } }],
  currentDocument: cur ? { updateTime: cur } : { exists: false }
});
const wPatch = (path, data, cur) => ({ update: { name: docName(path), fields: fieldsOf(data) }, updateMask: { fieldPaths: Object.keys(data) }, currentDocument: { updateTime: cur } });

/* ---------- Service account access token (cached per isolate) ---------- */
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
let tokenCache = { t: '', exp: 0 };
let tokenInFlight = null;
async function accessToken(env) {
  if (tokenCache.t && tokenCache.exp > Date.now() + 60000) return tokenCache.t;
  if (tokenInFlight) return tokenInFlight;
  tokenInFlight = (async () => {
    const sa = JSON.parse(env.FB_SA_JSON);
    const now = Math.floor(Date.now() / 1000);
    const head = b64u(enc.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claim = b64u(enc.encode(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })));
    const der = Uint8Array.from(atob(String(sa.private_key).replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${head}.${claim}`));
    const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(8000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${head}.${claim}.${b64u(sig)}` });
    if (!r.ok) throw new Error('Service account token refused');
    const j = await r.json();
    tokenCache = { t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 };
    return tokenCache.t;
  })();
  try { return await tokenInFlight; } finally { tokenInFlight = null; }
}

/* The Firestore operations the handlers need; tests pass a fake with the same shape. */
export function makeFs(env) {
  const call = async (url, init = {}) => fetch(url, { ...init, headers: { Authorization: `Bearer ${await accessToken(env)}`, 'Content-Type': 'application/json' } });
  return {
    async get(path) {
      const r = await call(`${FS_URL}/${path}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`Firestore ${r.status}`);
      return decode(await r.json());
    },
    async patch(path, data, deep = false) {
      const keys = Object.keys(data);
      if (!keys.length) return true;
      const paths = [];
      for (const k of keys) {
        const v = data[k];
        if (deep && v && typeof v === 'object' && !Array.isArray(v)) {
          for (const sub of Object.keys(v)) paths.push(`${k}.${sub}`);
        } else {
          paths.push(k);
        }
      }
      if (!paths.length) return true;
      const mask = paths.map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`).join('&');
      const r = await call(`${FS_URL}/${path}?${mask}`, { method: 'PATCH', body: JSON.stringify({ fields: fieldsOf(data) }) });
      if (!r.ok) throw new Error(`Firestore PATCH ${r.status}`);
      return true;
    },
    async hasOrder(phones) {
      const r = await call(`${FS_URL}:runQuery`, { method: 'POST', body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'orders' }], where: { fieldFilter: { field: { fieldPath: 'p' }, op: 'IN', value: { arrayValue: { values: phones.map((p) => ({ stringValue: p })) } } } }, limit: 1 } }) });
      if (!r.ok) throw new Error(`Firestore ${r.status}`);
      return (await r.json()).some((x) => x.document);
    },
    // true = committed, false = a precondition failed (someone else changed the data first: retry)
    async commit(writes) {
      const r = await call(`${FS_URL}:commit`, { method: 'POST', body: JSON.stringify({ writes }) });
      if (r.ok) return true;
      if (r.status === 409 || r.status === 412 || r.status === 400) {
        const j = await r.json().catch(() => ({}));
        const s = j && j.error && j.error.status;
        if (s === 'ABORTED' || s === 'FAILED_PRECONDITION' || s === 'ALREADY_EXISTS') return false;
      }
      throw new Error(`Firestore commit ${r.status}`);
    }
  };
}

/* ---------- Pricing from the live menu ---------- */
const round1 = (n) => Math.round(n * 10) / 10;
const distKm = (lat, lng) => {
  const rad = Math.PI / 180;
  const dLat = (lat - SHOP.lat) * rad, dLng = (lng - SHOP.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(SHOP.lat * rad) * Math.cos(lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};
// Same bands as the storefront: free up to 5 km, Rs 15/km to 10 km, Rs 20/km beyond; nothing past 15 km.
export const deliveryFee = (km) => { const k = round1(km); return Math.round(15 * Math.max(0, Math.min(k, 10) - 5) + 20 * Math.max(0, k - 10)); };

export function menuPricer(menu, oos = []) {
  const m = menu || {};
  const px = m.px && typeof m.px === 'object' ? m.px : {};
  const off = new Set([...(Array.isArray(m.hid) ? m.hid : []), ...(Array.isArray(m.del) ? m.del : []), ...oos]);
  return (id, t) => {
    if (typeof id !== 'string' || off.has(id)) return 0;
    const h = (Array.isArray(px[id]) ? px[id] : []).map((s) => String(s).split(':').map(Number)).filter(([a, b]) => Number.isFinite(a) && Number.isInteger(b)).sort((a, b) => a[0] - b[0]);
    if (h.length) { let p = h[0][1]; for (const [a, b] of h) if (a <= t) p = b; return p; }
    return Object.hasOwn(BASE_PRICES, id) ? BASE_PRICES[id] : 0;
  };
}

/* ---------- Coupon rules (pure) ---------- */
const rupee = (n) => `\u20b9${n}`;
const pair = (s) => { const i = String(s || '').lastIndexOf(':'); return i > 0 ? [s.slice(0, i), Math.max(1, parseInt(s.slice(i + 1), 10) || 1)] : null; };

/* x: { now, ch: 'on'|'ctr', svc, sub, fee, qty: Map(id -> n), price: (id) => rupees, phone: digits or '', uses, hasOrder }.
   Returns { ok: true, disc } or { ok: false, reason }. Never lets the bill drop below Rs 1. */
export function evaluate(c, x) {
  const no = (reason) => ({ ok: false, reason });
  if (!c || c.on !== true) return no('This coupon is not active');
  if (c.from && x.now < c.from) return no('This coupon is not valid yet');
  if (c.to && x.now > c.to) return no('This coupon has expired');
  if (c.ch !== 'both' && c.ch !== x.ch) return no(x.ch === 'ctr' ? 'This coupon is for online orders only' : 'This coupon works at the counter only');
  if (Array.isArray(c.svc) && c.svc.length && !c.svc.includes(x.svc)) return no('This coupon does not apply to this kind of order');
  if (c.min && x.sub < c.min) return no(`Spend ${rupee(c.min)} or more to use this coupon`);
  if (c.lim && (c.used || 0) >= c.lim) return no('This coupon has been fully used');
  if ((c.pp || c.first) && !x.phone) return no('Enter your mobile number to use this coupon');
  if (c.pp && x.uses >= c.pp) return no('You have already used this coupon');
  if (c.first && x.hasOrder) return no('This coupon is for a first order only');
  let disc = 0;
  if (c.t === 'pct') {
    disc = Math.floor((x.sub * (Number(c.v) || 0)) / 100);
    if (c.cap) disc = Math.min(disc, c.cap);
  } else if (c.t === 'flat') {
    disc = Number(c.v) || 0;
  } else if (c.t === 'ship') {
    if (x.svc !== 'deliver' || !(x.fee > 0)) return no('This coupon is for home delivery with a delivery fee');
    return { ok: true, disc: x.fee };
  } else if (c.t === 'bxgy') {
    const buy = pair(c.buy), get = pair(c.get);
    if (!buy || !get) return no('This coupon is not set up correctly');
    const have = (id) => x.qty.get(id) || 0;
    const same = buy[0] === get[0];
    if (have(buy[0]) < buy[1] + (same ? get[1] : 0) || have(get[0]) < get[1]) return no('Add the items this offer needs to use the coupon');
    disc = x.price(get[0]) * get[1];
  } else return no('This coupon is not set up correctly');
  disc = Math.min(Math.floor(disc), x.sub - 1);
  return disc > 0 ? { ok: true, disc } : no('This coupon gives nothing on this order');
}

/* ---------- Helpers ---------- */
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const digitsOf = (p) => String(p || '').replace(/\D/g, '');
const tenDigits = (p) => { const d = digitsOf(p); return d.length > 10 ? d.slice(-10) : d; };
async function phoneHash(env, p) {
  const d = tenDigits(p);
  if (d.length < 7) return '';
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(`${env.COUPON_SALT || PROJECT_ID}:${d}`));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const phoneVariants = (p) => { const d = tenDigits(p); return d.length === 10 ? [d, `+91${d}`, `91${d}`, `+${d}`] : [String(p)]; };

// Lines are [id, qty]; duplicates merge, quantities are 1..25, at most 60 products.
function readLines(raw) {
  const merged = new Map();
  (Array.isArray(raw) ? raw : []).slice(0, 60).forEach((l) => {
    const id = Array.isArray(l) ? l[0] : null, q = Math.floor(Number(Array.isArray(l) ? l[1] : 0));
    if (typeof id === 'string' && q >= 1 && q <= 25) merged.set(id, Math.min(25, (merged.get(id) || 0) + q));
  });
  return merged;
}

async function loadCommon(fs, ctr) {
  const [menu, store] = await Promise.all([fs.get('config/menu'), ctr ? null : fs.get('config/store')]);
  const s = store ? store.data : {};
  return { price: menuPricer(menu && menu.data, ctr ? [] : Array.isArray(s.oos) ? s.oos : []), store: s };
}

function priceCart(qty, price, now) {
  let sub = 0;
  for (const [id, q] of qty) {
    const p = price(id, now);
    if (!(p > 0)) return null;
    sub += p * q;
  }
  return sub;
}

// What the coupon gives on this cart; reads the coupon and the usage the evaluator needs.
async function assess(fs, env, { code, ch, svc, qty, price, sub, fee, phone, now }) {
  const doc = await fs.get(`coupons/${code}`);
  if (!doc) return { res: { ok: false, reason: 'Coupon code not found' } };
  const ph = await phoneHash(env, phone);
  const use = ph ? await fs.get(`couponUse/${code}_${ph}`) : null;
  const c = doc.data;
  const hasOrder = c.first && ph ? await fs.hasOrder(phoneVariants(phone)) : false;
  const res = evaluate(c, { now, ch, svc, sub, fee, qty, price: (id) => price(id, now), phone: ph ? tenDigits(phone) : '', uses: use ? use.data.n || 0 : 0, hasOrder });
  return { res, doc, use, ph, lbl: clean(c.lbl, 120) };
}

/* ---------- Handlers: return [status, body] ---------- */
const bad = (m) => [400, { error: m }];

function readDelivery(b) {
  const lat = Number(b.lat), lng = Number(b.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const km = distKm(lat, lng);
  return km <= 15 ? { lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, fee: deliveryFee(distKm(Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5)) } : null;
}

export async function handleCoupon(path, body, who, env, deps = {}) {
  if (!env.FB_SA_JSON && !deps.fs) return [501, { error: 'Coupons are not configured on the relay' }];
  const fs = deps.fs || makeFs(env);
  const now = deps.now || Date.now();
  const log = deps.log || (() => {});
  const uid = who.claims.sub;
  const svcOf = (v) => (v === 'take' ? 'take' : v === 'deliver' ? 'deliver' : 'dine');

  if (path === '/coupon/check') {
    const code = String(body.cp || '').toUpperCase().trim();
    if (!CODE_RE.test(code)) return [200, { ok: false, reason: 'Coupon code not found' }];
    const ctr = who.admin && body.ch === 'ctr';
    const qty = readLines(body.it);
    if (!qty.size) return bad('Your cart is empty');
    const { price } = await loadCommon(fs, ctr);
    const sub = priceCart(qty, price, now);
    if (sub === null) return bad('An item is no longer available');
    const svc = svcOf(body.svc);
    let fee = 0;
    if (svc === 'deliver') { const d = readDelivery(body); fee = d ? d.fee : 0; }
    const a = await assess(fs, env, { code, ch: ctr ? 'ctr' : 'on', svc, qty, price, sub, fee, phone: body.p, now });
    if (!a.res.ok) log('coupon_rejected', { code, reason: a.res.reason, uid });
    return [200, a.res.ok ? { ok: true, disc: a.res.disc, lbl: a.lbl, sub, fee } : { ok: false, reason: a.res.reason }];
  }

  if (path === '/order') {
    const b = body;
    if (!ORDER_ID_RE.test(String(b.id))) return bad('Invalid order');
    const { price, store } = await loadCommon(fs, false);
    if (store.open === false) return [403, { error: 'Online ordering is closed right now' }];
    const qty = readLines(b.it);
    if (!qty.size) return bad('Your cart is empty');
    const sub = priceCart(qty, price, now);
    if (sub === null) return bad('An item is no longer available');
    const svc = svcOf(b.svc);
    const name = clean(b.n, 40);
    const phone = String(b.p ?? '').replace(/[^\d+]/g, '').slice(0, 15);
    if (!name || !(svc === 'deliver' ? /^[+0-9]{10,16}$/ : /^[+0-9]{7,16}$/).test(phone)) return bad('Enter your name and mobile number');
    const em = clean(b.em, 80).toLowerCase();
    const doc = { id: b.id, n: name, p: phone, nt: clean(b.nt, 140), it: [...qty].map(([id, q]) => `${id}:${q}`), pay: b.pay === 'counter' ? 'counter' : 'upi', svc, tbl: svc === 'dine' ? clean(b.tbl, 8) : '', uid };
    if (EMAIL_RE.test(em)) doc.em = em;
    let fee = 0;
    if (svc === 'deliver') {
      if (store.del !== true) return [403, { error: 'Home delivery is not available right now' }];
      const d = readDelivery(b);
      const addr = clean(b.addr, 200);
      if (!d || addr.length < 8) return bad('Check the delivery address and location');
      fee = d.fee;
      Object.assign(doc, { addr, lat: d.lat, lng: d.lng, fee });
      if (/^\d{4}$/.test(String(b.otp))) doc.otp = String(b.otp);
    }
    const code = String(b.cp || '').toUpperCase().trim();
    // Sending the same order again (a retry after a dropped connection) returns the order already placed instead of using the coupon twice.
    const existing = async () => {
      const ex = await fs.get(`orders/${b.id}`);
      if (!ex) return null;
      const d = ex.data;
      return d.uid === uid ? [200, { ok: true, existing: true, id: b.id, sub: d.sub, fee: d.fee || 0, disc: d.disc || 0, total: d.total, ...(d.cp ? { cp: d.cp } : {}) }] : [409, { error: 'That order already exists' }];
    };
    const again = await existing();
    if (again) return again;
    for (let attempt = 0; attempt < 4; attempt++) {
      let disc = 0, a = null;
      if (code) {
        if (!CODE_RE.test(code)) return [409, { ok: false, reason: 'Coupon code not found' }];
        a = await assess(fs, env, { code, ch: 'on', svc, qty, price, sub, fee, phone, now });
        if (!a.res.ok) { log('coupon_rejected', { code, reason: a.res.reason, uid }); return [409, { ok: false, reason: a.res.reason }]; }
        disc = a.res.disc;
      }
      const total = sub + fee - disc;
      if (!(total > 0 && total <= MAX_TOTAL)) return bad('This order is too large to place online');
      const writes = [wCreate(`orders/${b.id}`, { ...doc, sub, total, ...(code ? { cp: code, disc } : {}) }, 'at')];
      if (code) {
        writes.push(wCreate(`redemptions/${b.id}`, { cp: code, disc, ph: a.ph, uid, rel: false }, 'at'));
        writes.push(wBump(`coupons/${code}`, 'used', 1, a.doc.updateTime));
        if (a.ph) writes.push(wBump(`couponUse/${code}_${a.ph}`, 'n', 1, a.use && a.use.updateTime));
      }
      if (await fs.commit(writes)) { if (code) log('coupon_redeemed', { code, order: b.id, disc }); return [200, { ok: true, id: b.id, sub, fee, disc, total, ...(code ? { cp: code } : {}) }]; }
      const raced = await existing();
      if (raced) return raced;
    }
    return [409, { error: 'Busy, please try again' }];
  }

  if (!who.admin && path !== '/coupon/release') return [401, { error: 'Unauthorized' }];

  if (path === '/coupon/claim') {
    const code = String(body.cp || '').toUpperCase().trim();
    if (!CODE_RE.test(code) || !ORDER_ID_RE.test(String(body.id))) return bad('Invalid coupon or order');
    const qty = readLines(body.it);
    if (!qty.size) return bad('The bill is empty');
    const { price } = await loadCommon(fs, true);
    const sub = priceCart(qty, price, now);
    if (sub === null) return bad('An item is no longer available');
    for (let attempt = 0; attempt < 4; attempt++) {
      const a = await assess(fs, env, { code, ch: 'ctr', svc: svcOf(body.svc) === 'take' ? 'take' : 'dine', qty, price, sub, fee: 0, phone: body.p, now });
      if (!a.res.ok) return [409, { ok: false, reason: a.res.reason }];
      const writes = [wCreate(`redemptions/${body.id}`, { cp: code, disc: a.res.disc, ph: a.ph, uid, rel: false }, 'at'), wBump(`coupons/${code}`, 'used', 1, a.doc.updateTime)];
      if (a.ph) writes.push(wBump(`couponUse/${code}_${a.ph}`, 'n', 1, a.use && a.use.updateTime));
      if (await fs.commit(writes)) { log('coupon_claimed', { code, order: body.id, disc: a.res.disc }); return [200, { ok: true, cp: code, disc: a.res.disc }]; }
      if (await fs.get(`redemptions/${body.id}`)) return [409, { error: 'This bill already has a coupon' }];
    }
    return [409, { error: 'Busy, please try again' }];
  }

  return [404, { error: 'Not found' }];
}

/* Releases the coupon use of an order. Allowed for the order's customer or an admin once the order was rejected, or for an admin when the
   order was never written (a counter bill that failed after the claim). Safe to repeat. */
export async function releaseCoupon(body, who, env, deps = {}) {
  if (!env.FB_SA_JSON && !deps.fs) return [501, { error: 'Coupons are not configured on the relay' }];
  const fs = deps.fs || makeFs(env);
  const id = String(body.id || '');
  if (!ORDER_ID_RE.test(id)) return bad('Invalid order');
  for (let attempt = 0; attempt < 4; attempt++) {
    const red = await fs.get(`redemptions/${id}`);
    if (!red || red.data.rel === true) return [200, { ok: true, released: false }];
    const order = await fs.get(`orders/${id}`);
    const st = order ? await fs.get(`status/${id}`) : null;
    const allowed = order ? (who.admin || order.data.uid === who.claims.sub) && st && st.data.s === 'rejected' : who.admin;
    if (!allowed) return [403, { error: 'This coupon use cannot be released' }];
    const code = red.data.cp;
    const coupon = await fs.get(`coupons/${code}`);
    const use = red.data.ph ? await fs.get(`couponUse/${code}_${red.data.ph}`) : null;
    const writes = [wPatch(`redemptions/${id}`, { rel: true }, red.updateTime)];
    if (coupon) writes.push(wBump(`coupons/${code}`, 'used', -1, coupon.updateTime));
    if (use) writes.push(wBump(`couponUse/${code}_${red.data.ph}`, 'n', -1, use.updateTime));
    if (await fs.commit(writes)) { if (deps.log) deps.log('coupon_released', { code, order: id }); return [200, { ok: true, released: true }]; }
  }
  return [409, { error: 'Busy, please try again' }];
}
