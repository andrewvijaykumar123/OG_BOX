import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Secret scan over every tracked file. Public identifiers that are meant to ship (Firebase web config, VAPID public key)
 * are allow-listed by path in ALLOW_FILES; test constants are allow-listed by marker `test-only` on the same line.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** @type {[string, RegExp][]} */
/** @type {[string, RegExp][]} */
const RULES = [
  ['private key block', /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Razorpay live key', /\brzp_live_[A-Za-z0-9]{10,}\b/],
  ['Stripe live key', /\bsk_live_[A-Za-z0-9]{16,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Cloudflare API token', /\b(?:CLOUDFLARE_API_TOKEN|CF_API_TOKEN)\s*[:=]\s*['"]?[A-Za-z0-9_-]{30,}/],
  ['hard-coded credential', /\b(?:password|passwd|secret|api[_-]?key|token)\b\s*[:=]\s*['"][A-Za-z0-9+/_=-]{20,}['"]/i],
];
const ALLOW_FILES = [
  /^storefront\/fb-config\.js$/,
  /^admin\/fb-config\.js$/, // Firebase web config is public by design
  /^storefront\/fb\.js$/,
  /^admin\/fb\.js$/, // vendored Firebase SDK bundle
  /^tests\/tools\/grant-admin\.mjs$/, // uses the public Firebase web API key (same value as fb-config.js)
  /^platform\/package-lock\.json$/,
  /^platform\/scan-allow\.txt$/,
];
const SKIP = [/\.(png|jpe?g|webp|ico|woff2?|pdf|lock)$/i, /(^|\/)vendor\//, /(^|\/)node_modules\//];

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);
const findings = [];
for (const f of files) {
  const rel = f.split(sep).join('/');
  if (SKIP.some((r) => r.test(rel)) || ALLOW_FILES.some((r) => r.test(rel))) continue;
  let text;
  try {
    text = readFileSync(join(root, f), 'utf8');
  } catch {
    continue;
  }
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.includes('test-only') || line.length > 2000) return;
    for (const [name, re] of RULES)
      if (re.test(line)) findings.push(`${relative(root, join(root, f))}:${i + 1}: ${name}`);
  });
}
if (findings.length) {
  console.error(`Possible secrets found:\n${findings.join('\n')}`);
  process.exit(1);
}
console.log(`secret scan clean (${files.length} files)`);
