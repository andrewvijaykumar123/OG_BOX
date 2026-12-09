#!/usr/bin/env node
/* axe-core WCAG 2.1 A/AA across device classes: phone, tablet, desktop, TV; storefront, admin sign-in, Ayini key screens.
   axe is evaluated through the DevTools runtime because the sites' CSP forbids injected scripts.
   Usage: node tests/a11y/axe-matrix.mjs [--apps storefront,admin,ayini]   (axe-core is read from %TEMP%\lhrules\node_modules, see axe-audit.mjs) */
import fs from 'node:fs';
import path from 'node:path';
import { launch, contextOptions, VIEWPORTS, parseArgs } from '../devices.mjs';
import { serve, ayiniUp, ayiniLogin, report } from '../static.mjs';

const ROOT = path.resolve(process.cwd());
const ARGS = parseArgs();
const axeSrc = fs.readFileSync(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const srv = await serve(ROOT);
const up = await ayiniUp();
const apps = (ARGS.apps || ['storefront', 'admin', 'ayini']).filter((a) => a !== 'ayini' || up);
const SIZES = ['phone', 'tablet', 'laptop-wide', 'tv-1080p'].map((n) => VIEWPORTS.find((v) => v.name === n));
const AYINI_VIEWS = ['overview', 'brands/spice-route', 'alerts', 'billing'];

const failures = [];
let passes = 0;
const browser = await launch('chromium');
for (const app of apps) {
  for (const vp of SIZES) {
    const ctx = await browser.newContext(contextOptions(vp, 'chromium'));
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    const scan = async (label) => {
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: `(async()=>{${axeSrc};const r=await axe.run(document,{runOnly:['wcag2a','wcag2aa','wcag21a','wcag21aa']});return JSON.stringify(r.violations.map(v=>({id:v.id,impact:v.impact,n:v.nodes.length,t:v.nodes[0].target.join(' ')})))})()`,
        awaitPromise: true,
        returnByValue: true
      });
      const v = JSON.parse(result.value ?? '[]');
      if (!v.length) passes++;
      for (const x of v) failures.push(`${app} ${vp.name} ${label}: axe ${x.id} (${x.impact}) x${x.n} [${x.t}]`);
    };
    try {
      if (app === 'ayini') {
        await ayiniLogin(page);
        for (const v of AYINI_VIEWS) { await page.evaluate((h) => { location.hash = `/${h}`; }, v); await page.waitForTimeout(900); await scan(v); }
      } else {
        await page.goto(`${srv.base}/${app}/index.html`, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(app === 'storefront' ? 2600 : 1500);
        await scan('home');
      }
    } catch (e) {
      failures.push(`${app} ${vp.name}: harness error [${String(e.message).split('\n')[0]}]`);
    }
    await ctx.close();
  }
}
await browser.close();
srv.close();
report('axe', passes, failures);
