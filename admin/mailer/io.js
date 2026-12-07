'use strict';
/* Real Firestore store and Gmail SMTP transport for the mailer scripts. */
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const { SHOP } = require('./lib');

/* The mailbox the shop sends from. It must be the same Gmail account whose app password is stored as
   GMAIL_APP_PASSWORD (Worker secret / GitHub Actions secret). Set GMAIL_USER to use a different mailbox
   without editing this file; the Worker reads GMAIL_USER the same way. */
const SENDER = (process.env.GMAIL_USER || 'andrewvijaykumar123@gmail.com').trim().toLowerCase();
const PAGE = 300;

function need(name) {
  const v = process.env[name];
  if (!v) { console.error(`Missing secret ${name}`); process.exit(1); }
  return v;
}

function connect() {
  const cred = JSON.parse(need('FIREBASE_SERVICE_ACCOUNT'));
  admin.initializeApp({ credential: admin.credential.cert(cred) });
  const db = admin.firestore();
  const ts = (d) => (d.at && d.at.toMillis ? d.at.toMillis() : 0);
  const mapOrders = (snap) => snap.docs.map((d) => ({ id: d.id, data: d.data(), ts: ts(d.data()) })).filter((x) => x.ts);
  // Page to the end instead of silently truncating a busy period, and batch status reads instead of one get per order.
  async function all(query) {
    const out = [];
    let page = query;
    for (;;) {
      const snap = await page.limit(PAGE).get();
      out.push(...snap.docs);
      if (snap.size < PAGE) break;
      page = query.startAfter(snap.docs[snap.docs.length - 1]);
    }
    return { docs: out };
  }
  async function byId(collection, ids) {
    const out = {};
    const list = [...new Set(ids)].filter(Boolean);
    for (let i = 0; i < list.length; i += PAGE) {
      const refs = list.slice(i, i + PAGE).map((id) => db.doc(`${collection}/${id}`));
      if (!refs.length) continue;
      const snaps = await db.getAll(...refs);
      snaps.forEach((s) => { if (s.exists) out[s.id] = s.data(); });
    }
    return out;
  }
  return {
    config: async () => { const s = await db.doc('config/store').get(); return s.exists ? s.data() : {}; },
    menu: async () => { const s = await db.doc('config/menu').get(); return s.exists ? s.data() : null; },
    recentOrders: async (sinceMs) => mapOrders(await all(db.collection('orders').where('at', '>=', admin.firestore.Timestamp.fromMillis(sinceMs)).orderBy('at'))),
    ordersBetween: async (a, b) => mapOrders(await all(db.collection('orders').where('at', '>=', admin.firestore.Timestamp.fromMillis(a)).where('at', '<', admin.firestore.Timestamp.fromMillis(b)).orderBy('at'))),
    status: async (id) => { const s = await db.doc(`status/${id}`).get(); return s.exists ? s.data() : null; },
    statuses: (ids) => byId('status', ids),
    mail: async (id) => { const s = await db.doc(`mail/${id}`).get(); return s.exists ? s.data() : null; },
    mails: (ids) => byId('mail', ids),
    claimed: async (id, key, now) => { const s = await db.doc(`mailq/${id}_${key}`).get(); const at = s.exists && s.data().at; return !!(at && at.toMillis && now - at.toMillis() < 180000); },
    setMail: (id, patch) => db.doc(`mail/${id}`).set(patch, { merge: true }),
    recipients: async () => { const s = await db.doc('reportcfg/recipients').get(); return s.exists && Array.isArray(s.data().to) ? s.data().to : []; }
  };
}

function transport() {
  const t = nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: SENDER, pass: need('GMAIL_APP_PASSWORD').replace(/\s+/g, '') } });
  return (msg) => t.sendMail({ from: `"${SHOP}" <${SENDER}>`, replyTo: SENDER, ...msg });
}

module.exports = { connect, transport, SENDER };
