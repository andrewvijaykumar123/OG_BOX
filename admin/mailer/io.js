'use strict';
/* Real Firestore store and Gmail SMTP transport for the mailer scripts. */
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');
const { SHOP } = require('./lib');

/* The mailbox the shop sends from. It must be the same Gmail account whose app password is stored as
   GMAIL_APP_PASSWORD (Worker secret / GitHub Actions secret). Set GMAIL_USER to use a different mailbox
   without editing this file; the Worker reads GMAIL_USER the same way. */
const SENDER = (process.env.GMAIL_USER || 'andrewvijaykumar123@gmail.com').trim().toLowerCase();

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
  return {
    config: async () => { const s = await db.doc('config/store').get(); return s.exists ? s.data() : {}; },
    menu: async () => { const s = await db.doc('config/menu').get(); return s.exists ? s.data() : null; },
    recentOrders: async (sinceMs) => mapOrders(await db.collection('orders').where('at', '>=', admin.firestore.Timestamp.fromMillis(sinceMs)).limit(1000).get()),
    ordersBetween: async (a, b) => {
      const out = [];
      let q = db.collection('orders').where('at', '>=', admin.firestore.Timestamp.fromMillis(a)).where('at', '<', admin.firestore.Timestamp.fromMillis(b)).orderBy('at').limit(1000);
      while (true) {
        const snap = await q.get();
        if (snap.empty) break;
        out.push(...mapOrders(snap));
        if (snap.size < 1000) break;
        q = q.startAfter(snap.docs[snap.docs.length - 1]);
      }
      return out;
    },
    phonesBetween: async (a, b) => {
      const out = [];
      let q = db.collection('orders').where('at', '>=', admin.firestore.Timestamp.fromMillis(a)).where('at', '<', admin.firestore.Timestamp.fromMillis(b)).orderBy('at').select('p').limit(1000);
      while (true) {
        const snap = await q.get();
        if (snap.empty) break;
        for (const d of snap.docs) out.push({ id: d.id, data: d.data() });
        if (snap.size < 1000) break;
        q = q.startAfter(snap.docs[snap.docs.length - 1]);
      }
      return out;
    },
    status: async (id) => { const s = await db.doc(`status/${id}`).get(); return s.exists ? s.data() : null; },
    statusesFor: async (ids) => {
      const out = new Map();
      const uniq = [...new Set((ids || []).filter(Boolean))];
      for (let i = 0; i < uniq.length; i += 100) {
        const snaps = await db.getAll(...uniq.slice(i, i + 100).map((id) => db.doc(`status/${id}`)));
        snaps.forEach((s) => { if (s.exists) out.set(s.id, s.data()); });
      }
      return out;
    },
    mail: async (id) => { const s = await db.doc(`mail/${id}`).get(); return s.exists ? s.data() : null; },
    claimed: async (id, key, now) => { const s = await db.doc(`mailq/${id}_${key}`).get(); const at = s.exists && s.data().at; return !!(at && at.toMillis && now - at.toMillis() < 180000); },
    setMail: (id, patch) => db.doc(`mail/${id}`).set(patch, { merge: true }),
    recipients: async () => { const s = await db.doc('reportcfg/recipients').get(); return s.exists && Array.isArray(s.data().to) ? s.data().to : []; }
  };
}

/* Zoho (ZOHO_API_KEY + ZOHO_FROM, the same settings as the Worker relay) is preferred when configured; Gmail SMTP is the fallback. */
function transport() {
  const zoho = process.env.ZOHO_API_KEY && process.env.ZOHO_FROM;
  const gmail = zoho ? process.env.GMAIL_APP_PASSWORD : need('GMAIL_APP_PASSWORD');
  const t = gmail ? nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: SENDER, pass: gmail.replace(/\s+/g, '') } }) : null;
  const viaGmail = (msg) => t.sendMail({ from: `"${SHOP}" <${SENDER}>`, replyTo: SENDER, ...msg });
  const viaZoho = async ({ to, subject, text, html }) => {
    const key = process.env.ZOHO_API_KEY.trim();
    const hosts = [...new Set([process.env.ZOHO_HOST || 'cpaas.zoho.in', 'api.zeptomail.in', 'cpaas.zoho.in'])];
    let res;
    for (const host of hosts) {
      res = await fetch(`https://${host}/v1.1/email`, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: /^Zoho-enczapikey /.test(key) ? key : `Zoho-enczapikey ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ from: { address: process.env.ZOHO_FROM, name: SHOP }, to: [{ email_address: { address: to } }], reply_to: [{ address: SENDER }], subject, textbody: text, htmlbody: html })
      });
      if (res.ok || ![401, 403, 404].includes(res.status)) break;
    }
    if (!res.ok) throw Object.assign(new Error(`Zoho ${res.status}`), { code: `zoho-${res.status}` });
  };
  if (!zoho) return viaGmail;
  return async (msg) => {
    try { await viaZoho(msg); } catch (e) {
      if (!t) throw e;
      await viaGmail(msg);
    }
  };
}


module.exports = { connect, transport, SENDER };
