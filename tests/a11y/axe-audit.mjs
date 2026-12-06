#!/usr/bin/env node
'use strict';
/* Full axe-core WCAG 2.1 A/AA + best-practice scan of live OG Box pages.
   The pages ship a strict CSP (script-src 'self'), so axe is evaluated through the DevTools runtime
   instead of being injected as a <script> — that is allowed where a script tag is not.

   node tests/a11y/axe-audit.mjs https://ogbox.pages.dev/ https://ogbox-admin.pages.dev/
   Deps (not shipped with the repo): playwright-core and axe-core, resolved from node_modules or %TEMP%\lhrules.
*/
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function resolveMod(name) {
  try { return require(name); } catch { /* fall through */ }
  const local = path.join(process.env.TEMP || '', 'lhrules', 'node_modules', name);
  try { return require(local); } catch {
    console.error(`Missing ${name}. Install it once:  cd %TEMP% && mkdir lhrules && cd lhrules && npm i playwright-core@1.47.0 axe-core@4.10.2`);
    process.exit(2);
  }
}
const { chromium } = resolveMod('playwright-core');
const axePath = path.join(process.env.TEMP || '', 'lhrules', 'node_modules', 'axe-core', 'axe.min.js');
const axeSrc = fs.existsSync(axePath) ? fs.readFileSync(axePath, 'utf8') : null;
if (!axeSrc) { console.error('axe-core/axe.min.js not found; see the install hint above'); process.exit(2); }

const urls = process.argv.slice(2).filter((a) => /^https?:/.test(a));
if (!urls.length) { console.error('usage: node tests/a11y/axe-audit.mjs <url> [url...]'); process.exit(2); }

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const report = [];
for (const url of urls) {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForTimeout(2500);
    await page.evaluate(axeSrc);
    const r = await page.evaluate(async () => {
      const res = await window.axe.run(document, { resultTypes: ['violations'], runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } });
      return {
        violations: res.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) })),
        passes: res.passes.length,
        incomplete: res.incomplete.length
      };
    });
    report.push({ url, ...r });
    const worst = r.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious').length;
    console.log(`${worst ? 'FAIL' : 'PASS'}  ${url}  violations=${r.violations.length} (critical/serious=${worst}) passes=${r.passes}`);
    for (const v of r.violations) console.log(`        ${v.impact.padEnd(9)} ${v.id}  x${v.nodes}  ${v.help}`);
  } catch (e) {
    console.log(`ERROR ${url}  ${e.message}`);
    report.push({ url, error: e.message });
  } finally { await page.close(); }
}
await browser.close();
const outDir = path.join(process.cwd(), 'tests', 'reports');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'axe.json'), JSON.stringify(report, null, 2));
const blocking = report.some((r) => (r.violations || []).some((v) => v.impact === 'critical' || v.impact === 'serious'));
process.exit(blocking ? 1 : 0);
