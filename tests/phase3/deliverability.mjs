#!/usr/bin/env node
'use strict';
/* Phase 3: deliverability baseline for the sender mailbox.
   OG Box sends From: andrewvijaykumar123@gmail.com, so SPF/DKIM/DMARC are Google's records, not ours.
   This script records the published policy for that domain and checks what an operator can change,
   and flags the moment the shop moves to its own domain (where records DO need to be created).

   node tests/phase3/deliverability.mjs [sender@domain]
*/
import dns from 'node:dns/promises';

const sender = process.argv[2] || 'andrewvijaykumar123@gmail.com';
const domain = sender.split('@')[1];
const rows = [];
const say = (s) => { rows.push(s); console.log(s); };

async function txt(name) {
  try { return (await dns.resolveTxt(name)).map((r) => r.join('')).join(' | '); }
  catch (e) { return 'none (' + (e.code || 'error') + ')'; }
}
async function mx(name) {
  try { return (await dns.resolveMx(name)).sort((a, b) => a.priority - b.priority).map((m) => `${m.priority} ${m.exchange}`).join(', '); }
  catch (e) { return 'none (' + (e.code || 'error') + ')'; }
}

say(`sender: ${sender}`);
say(`domain: ${domain}`);
say(`MX:            ${await mx(domain)}`);
const spf = await txt(domain);
say(`SPF (TXT):     ${spf}`);
const dmarc = await txt('_dmarc.' + domain);
say(`DMARC:         ${dmarc}`);
for (const sel of ['google', 'default', 'selector1', 'k1']) {
  const t = await txt(`${sel}._domainkey.${domain}`);
  if (!t.startsWith('none')) say(`DKIM ${sel.padEnd(9)}: ${t.slice(0, 90)}…`);
}
const dkimAny = (await Promise.all(['google', 'default', 'selector1', 'k1'].map((s) => txt(`${s}._domainkey.${domain}`)))).filter((t) => !t.startsWith('none'));
say(`DKIM selectors published: ${dkimAny.length ? dkimAny.length : '0'}`);

const googleMail = /google|googlemail/i.test(await mx(domain));
const spfOk = /v=spf1/.test(spf) && /(redirect|include)[=:]_?spf\.google(mail)?\.com/.test(spf);
const dmarcOk = /v=DMARC1/.test(dmarc);

say('');
say(`VERDICT  hosted by Google Workspace/Gmail : ${googleMail ? 'yes' : 'no'}`);
say(`VERDICT  SPF authorises Google            : ${spfOk ? 'yes' : 'no'}`);
say(`VERDICT  DKIM                          : ${dkimAny.length ? 'selector published: ' + dkimAny.length : 'selector not enumerable (Google rotates it and signs every message; confirm from a received message)'}`);
say(`VERDICT  DMARC policy published           : ${dmarcOk ? 'yes (' + (/p=\w+/.exec(dmarc) || [''])[0] + ')' : 'no'}`);

const ownDomain = !googleMail;
if (ownDomain) {
  say('');
  say('ACTION   the sender is on its own domain: create these records before switching From:');
  say('         TXT  @                     "v=spf1 include:<provider> ~all"');
  say('         TXT  _dmarc                "v=DMARC1; p=quarantine; rua=mailto:owner@domain"');
  say('         TXT  <selector>._domainkey  (from the mail provider)');
  say('         TXT  @                     "v=DMARC1" alignment requires From: to match the domain');
} else {
  say('');
  say('NOTE     nothing to change: Google publishes SPF/DKIM and a p=none DMARC policy for gmail.com,');
  say('         so mail sent From: <name>@gmail.com is authenticated but not DMARC-enforced.');
  say('         Moving to a shop-owned domain later is the only deliverability upgrade available.');
}

import fs from 'node:fs';
import path from 'node:path';
const dir = path.join(process.cwd(), 'tests', 'reports');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'phase3-deliverability.txt'), rows.join('\n'));
