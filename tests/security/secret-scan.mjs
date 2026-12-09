#!/usr/bin/env node
'use strict';
/* Scans the working tree and the whole git history for credentials. Never prints a secret:
   evidence is masked to the first 4 characters plus the length.

   node tests/security/secret-scan.mjs            exit 1 on CRITICAL/HIGH findings
*/
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const run = (args) => {
  try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) { return ''; }
};
const mask = (s) => (s.length <= 4 ? '*'.repeat(s.length) : s.slice(0, 4) + '…(' + s.length + ')');
const findings = [];
const add = (sev, file, line, rule, evidence) => findings.push({ severity: sev, file, line, rule, evidence: mask(String(evidence || '')) });

/* ---------- 1. files that should never be tracked ---------- */
const BAD_FILES = [
  [/(^|\/)\.env(?!.*\.(example|sample|template)$)(\.|$)/i, 'environment file'],
  [/(^|\/)\.dev\.vars$/i, 'wrangler dev vars'],
  [/adminsdk.*\.json$/i, 'Firebase service-account key'],
  [/service[-_]?account.*\.json$/i, 'service-account key'],
  [/vapid-private\.json$/i, 'VAPID private key'],
  [/\.(pem|key|p12|pfx)$/i, 'private key file'],
  [/(^|\/)id_(rsa|ecdsa|ed25519)$/i, 'ssh private key']
];
const tracked = run(['ls-files']).split('\n').filter(Boolean);
for (const f of tracked) for (const [re, what] of BAD_FILES) if (re.test(f)) add('HIGH', f, 0, 'tracked ' + what, 'tracked in git');
const everAdded = [...new Set(run(['log', '--all', '--diff-filter=A', '--name-only', '--pretty=format:']).split('\n').filter(Boolean))];
for (const f of everAdded) for (const [re, what] of BAD_FILES) if (re.test(f)) add('HIGH', f, 0, 'historically committed ' + what, 'present in git history');

/* ---------- 2. secret patterns in tracked text files ---------- */
const SKIP = /(^|\/)(node_modules|vendor|\.git)\/|(^|\/)fb\.js$|package-lock\.json$|\.(png|jpe?g|webp|ico|woff2?|ttf|otf|mp4|pdf)$/i;
const RULES = [
  ['CRITICAL', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'PEM private key'],
  ['CRITICAL', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/, 'GitHub fine-grained token'],
  ['CRITICAL', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, 'GitHub token'],
  ['CRITICAL', /\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'],
  ['CRITICAL', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, 'Slack token'],
  ['CRITICAL', /\bsk_live_[A-Za-z0-9]{16,}\b/, 'Stripe live key'],
  ['CRITICAL', /\brzp_live_[A-Za-z0-9]{10,}\b/, 'Razorpay live key id'],
  ['CRITICAL', /\bya29\.[A-Za-z0-9_-]{40,}/, 'Google OAuth access token'],
  ['CRITICAL', /\b1\/\/0[A-Za-z0-9_-]{40,}/, 'Google OAuth refresh token'],
  ['CRITICAL', /-----BEGIN PGP PRIVATE KEY BLO[C]K-----/, 'PGP private key'],
  ['HIGH', /CLOUDFLARE_API_TOKEN\s*[:=]\s*["']?[A-Za-z0-9_-]{30,}/, 'Cloudflare API token literal'],
  ['HIGH', /\bhttps:\/\/[^\s\/:@]+:[^\s\/@]{6,}@/, 'credentials embedded in a URL'],
  ['HIGH', /"type"\s*:\s*"service_account"[\s\S]{0,400}"private_key"/, 'Google service-account JSON'],
  ['HIGH', /"kty"\s*:\s*"EC"[\s\S]{0,200}"d"\s*:\s*"[A-Za-z0-9_-]{20,}"/, 'private JWK (VAPID) in a file'],
  ['CRITICAL', /GMAIL_APP_PASSWORD\s*[:=]\s*["']?[A-Za-z0-9]{12,}["']?/, 'Gmail app password literal'],
  ['HIGH', /(?:api[_-]?secret|client[_-]?secret|auth[_-]?token)\s*[:=]\s*["'][^"']{16,}["']/i, 'hard-coded secret assignment'],
  ['WARN', /(?:password|passwd|pwd)\s*[:=]\s*["'][^"']{6,}["']/i, 'hard-coded password'],
  ['INFO', /\bAIza[0-9A-Za-z_-]{35}\b/, 'Firebase web API key (public by design)']
];
const scanned = [];
for (const f of tracked) {
  if (SKIP.test(f)) continue;
  let text;
  try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
  if (text.length > 3 * 1024 * 1024) continue;
  scanned.push(f);
  const lines = text.split('\n');
  for (const [sev, re, rule] of RULES) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (!m) continue;
      // Firebase web API keys are meant to ship in fb-config.js; anything else with one is a finding.
      if (rule.startsWith('Firebase web API key')) {
        if (/fb-config\.js$|mailer\/test|worker\/test|e2e\//.test(f)) add('INFO', f, i + 1, rule, m[0]);
        else add('WARN', f, i + 1, rule + ' outside fb-config.js', m[0]);
        continue;
      }
      add(sev, f, i + 1, rule, m[0]);
    }
  }
}

/* ---------- 3. .gitignore must cover the local secret files ---------- */
const gi = fs.existsSync(path.join(ROOT, '.gitignore')) ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8') : '';
const mustIgnore = [['node_modules', /node_modules/], ['.wrangler', /\.wrangler/], ['vapid-private.json', /vapid-private|tools\/vapid/]];
const ignoreGaps = mustIgnore.filter(([, re]) => !re.test(gi)).map(([n]) => n);

/* ---------- report ---------- */
const order = { CRITICAL: 0, HIGH: 1, WARN: 2, INFO: 3 };
findings.sort((a, b) => order[a.severity] - order[b.severity] || a.file.localeCompare(b.file));
const counts = findings.reduce((a, f) => ((a[f.severity] = (a[f.severity] || 0) + 1), a), {});
const report = { scannedAt: new Date().toISOString(), filesScanned: scanned.length, trackedFiles: tracked.length, ignoreGaps, counts, findings };
const outDir = path.join(ROOT, 'tests', 'reports');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'secret-scan.json'), JSON.stringify(report, null, 2));

console.log(`secret scan: ${scanned.length} files, ${tracked.length} tracked, history ${everAdded.length} paths`);
for (const f of findings) console.log(`  ${f.severity.padEnd(8)} ${f.file}${f.line ? ':' + f.line : ''}  ${f.rule}  ${f.evidence}`);
if (ignoreGaps.length) console.log('  WARN     .gitignore does not cover: ' + ignoreGaps.join(', '));
const blocking = (counts.CRITICAL || 0) + (counts.HIGH || 0);
console.log(blocking ? `\nFAILED: ${blocking} blocking finding(s)` : '\nPASSED: no blocking secrets in the tree or history');
process.exit(blocking ? 1 : 0);
