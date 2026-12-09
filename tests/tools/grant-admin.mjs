#!/usr/bin/env node
'use strict';
/* Onboard an admin console user: create the Firebase Auth account if it is missing and email the
   person a link to set their own password. Nothing secret is printed or stored here.

   node tests/tools/grant-admin.mjs --sa <service-account.json> --email someone@example.com [--no-mail] [--set-claim [--owner] | --revoke-claim]

   --set-claim grants the admin=true custom claim (--owner adds owner=true for the single owner account); --revoke-claim removes
   them and revokes the user's refresh tokens. Rules and the relay trust only these claims, never an email address.
*/
import fs from 'node:fs';
import crypto from 'node:crypto';

const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const webKey = () => process.env.FIREBASE_WEB_API_KEY
  || (fs.readFileSync(new URL('../../admin/fb-config.js', import.meta.url), 'utf8').match(/apiKey:\s*'([^']+)'/) || [])[1];
const SA = arg('sa');
const EMAIL = String(arg('email', '')).trim().toLowerCase();
const NO_MAIL = argv.includes('--no-mail');
const SET_CLAIM = argv.includes('--set-claim');
const REVOKE_CLAIM = argv.includes('--revoke-claim');
const OWNER = argv.includes('--owner');
const PROJECT = 'ogbox-d0c4d';
if (!SA || !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(EMAIL)) { console.error('usage: --sa <key.json> --email <address> [--no-mail]'); process.exit(2); }

const sa = JSON.parse(fs.readFileSync(SA, 'utf8'));
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const head = b64u({ alg: 'RS256', typ: 'JWT' });
const body = b64u({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform', aud: sa.token_uri, iat: now, exp: now + 3600 });
const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), sa.private_key).toString('base64url');

const tokRes = await fetch(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }) });
const token = (await tokRes.json()).access_token;
if (!token) { console.error('service-account token failed'); process.exit(1); }
const auth = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
const base = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`;

async function lookup() {
  const r = await fetch(base + ':lookup', { method: 'POST', headers: auth, body: JSON.stringify({ email: [EMAIL] }) });
  const j = await r.json().catch(() => ({}));
  return (j.users && j.users[0]) || null;
}

let user = await lookup();
let created = false;
if (!user) {
  const r = await fetch(base, { method: 'POST', headers: auth, body: JSON.stringify({ email: EMAIL, emailVerified: false, displayName: EMAIL.split('@')[0] }) });
  const j = await r.json().catch(() => ({}));
  if (r.status !== 200) { console.error('could not create the account:', JSON.stringify(j).slice(0, 300)); process.exit(1); }
  user = j; created = true;
}
console.log(`${created ? 'created' : 'existing'} Firebase user ${EMAIL} (uid ${user.localId})`);

if (!NO_MAIL) {
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${arg('key', webKey())}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestType: 'PASSWORD_RESET', email: EMAIL })
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 200) console.log(`password-setup email sent to ${EMAIL}`);
  else console.error('could not send the email:', JSON.stringify(j).slice(0, 300));
}

// Custom claims are the only source of admin rights (firestore.rules isAdmin()/isOwner(), relay isAdminClaims()).
if (SET_CLAIM || REVOKE_CLAIM) {
  let attrs = {};
  try { attrs = JSON.parse(user.customAttributes || '{}'); } catch (e) { attrs = {}; }
  if (REVOKE_CLAIM) { delete attrs.admin; delete attrs.owner; } else { attrs.admin = true; if (OWNER) attrs.owner = true; }
  const r = await fetch(base + ':update', { method: 'POST', headers: auth, body: JSON.stringify({ localId: user.localId, customAttributes: JSON.stringify(attrs) }) });
  const j = await r.json().catch(() => ({}));
  if (r.status !== 200) { console.error('could not update the claims:', JSON.stringify(j).slice(0, 300)); process.exit(1); }
  console.log(`${REVOKE_CLAIM ? 'revoked' : 'set'} claims on ${EMAIL}: ${JSON.stringify(attrs)} (the user must sign out and in, or wait up to an hour, for the new token)`);
  if (REVOKE_CLAIM) {
    const rv = await fetch(base + ':update', { method: 'POST', headers: auth, body: JSON.stringify({ localId: user.localId, validSince: String(Math.floor(Date.now() / 1000)) }) });
    console.log(rv.status === 200 ? 'refresh tokens revoked' : 'could not revoke refresh tokens');
  }
} else {
  console.log('no claim change requested: pass --set-claim [--owner] or --revoke-claim');
}
