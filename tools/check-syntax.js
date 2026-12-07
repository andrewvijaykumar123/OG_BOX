'use strict';
/* Fast syntax gate used by CI and local pre-deploy checks. */
const { spawnSync } = require('child_process');
const files = [
  'storefront/core.js',
  'storefront/app.js',
  'storefront/pwa.js',
  'storefront/sw.js',
  'admin/core.js',
  'admin/app.js',
  'admin/pwa.js',
  'admin/sw.js',
  'admin/mailtpl.js',
  'admin/mailer/io.js',
  'admin/mailer/lib.js',
  'admin/mailer/send.js',
  'admin/mailer/report.js',
  'admin/worker/relay.js'
];
let bad = 0;
for (const file of files) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (r.status === 0) continue;
  bad++;
  process.stderr.write(`${file}\n${r.stderr || r.stdout || 'syntax check failed'}\n`);
}
if (bad) process.exit(1);
console.log(`syntax ok (${files.length} files)`);
