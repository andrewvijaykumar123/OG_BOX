#!/usr/bin/env node
/* Ayini UI smoke: sign in, visit every screen at three viewports in both themes, and fail on console errors, horizontal
   overflow or axe-core WCAG 2.1 A/AA violations. axe is evaluated through the DevTools runtime (the site's CSP forbids
   injected scripts).

   AYINI_URL=http://localhost:8788 AYINI_USER=cornerstoneadmin AYINI_PASSWORD=... node tests/ayini/smoke.mjs
   Needs playwright-core and axe-core (see tests/a11y/axe-audit.mjs for the one-time install into %TEMP%\lhrules).
*/
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const base = path.join(process.env.TEMP || '', 'lhrules', 'node_modules');
const { chromium } = require(path.join(base, 'playwright-core'));
const axeSrc = fs.readFileSync(path.join(base, 'axe-core', 'axe.min.js'), 'utf8');
const url = process.env.AYINI_URL ?? 'http://localhost:8788';
const user = process.env.AYINI_USER ?? 'cornerstoneadmin';
const password = process.env.AYINI_PASSWORD;
if (!password) { console.error('Set AYINI_PASSWORD'); process.exit(2); }

const TABS = ['life', 'ent', 'pol', 'cfg', 'sec', 'br', 'menu', 'sup'];
const VIEWS = ['overview', 'brands', 'brands/spice-route', 'compare', 'alerts', 'usage', 'billing', 'comms', 'team', 'audit', 'settings', ...TABS.map((x) => `brands/spice-route/control?tab=${x}`)];
const VIEWPORTS = [[1440, 900], [820, 1100], [390, 844]];
const failures = [];
const browser = await chromium.launch({ channel: 'msedge', headless: true });

for (const theme of ['dark', 'light']) {
  for (const [width, height] of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.addInitScript((t) => localStorage.setItem('ayini.theme', t), theme);
    const page = await ctx.newPage();
    const tag = `${theme} ${width}px`;
    page.on('pageerror', (e) => failures.push(`${tag}: page error ${e}`));
    page.on('console', (m) => m.type() === 'error' && failures.push(`${tag}: console ${m.text()}`));
    await page.goto(url);
    await page.fill('#u', user);
    await page.fill('#p', password);
    await page.click('button.pri');
    await page.waitForSelector('.shell');
    const cdp = await ctx.newCDPSession(page);
    for (const v of VIEWS) {
      await page.evaluate((h) => (location.hash = `/${h}`), v);
      await page.waitForTimeout(1600);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (overflow > 2) failures.push(`${tag} ${v}: horizontal overflow ${overflow}px`);
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `(async()=>{${axeSrc};const r=await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']});return JSON.stringify(r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,t:v.nodes[0].target.join(' ')})))})()`,
        awaitPromise: true,
        returnByValue: true,
      });
      for (const x of JSON.parse(result.value ?? '[]')) failures.push(`${tag} ${v}: axe ${x.id} (${x.impact}) x${x.n} e.g. ${x.t}`);
    }
    await ctx.close();
  }
}
await browser.close();
if (failures.length) {
  console.error(`${failures.length} problem(s):\n${[...new Set(failures)].join('\n')}`);
  process.exit(1);
}
console.log(`ayini smoke ok: ${VIEWS.length} views x ${VIEWPORTS.length} viewports x 2 themes`);
