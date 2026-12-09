#!/usr/bin/env node
/* Device-behaviour suite: things a viewport matrix alone does not catch.
   orientation flip, reduced motion, 200% text scaling, safe-area (notch / home bar) support, print layout, system colour scheme.
   Usage: node tests/behaviour/behaviour.mjs [--engine chromium|webkit|firefox] [--apps storefront,admin,ayini] */
import fs from 'node:fs';
import path from 'node:path';
import { launch, contextOptions, VIEWPORTS, parseArgs } from '../devices.mjs';
import { serve, ayiniUp, ayiniLogin, report } from '../static.mjs';

const ROOT = path.resolve(process.cwd());
const ARGS = parseArgs();
const ENGINE = ARGS.engine || 'chromium';
const srv = await serve(ROOT, ENGINE);
const up = await ayiniUp();
const apps = (ARGS.apps || ['storefront', 'admin', 'ayini']).filter((a) => a !== 'ayini' || up);
const vp = (n) => VIEWPORTS.find((v) => v.name === n);
const overflow = () => document.documentElement.scrollWidth - document.documentElement.clientWidth;

let passes = 0;
const failures = [];
const check = (tag, name, ok, detail = '') => { if (ok) passes++; else failures.push(`${ENGINE} ${tag}: ${name}${detail ? ` [${detail}]` : ''}`); };

async function open(browser, app, v, extra = {}) {
  const ctx = await browser.newContext(contextOptions(v, ENGINE, extra));
  const page = await ctx.newPage();
  if (app === 'ayini') await ayiniLogin(page);
  else { await page.goto(`${srv.base}/${app}/index.html`, { waitUntil: 'load', timeout: 45000 }); await page.waitForTimeout(app === 'storefront' ? 2200 : 1200); }
  return { ctx, page };
}

const browser = await launch(ENGINE);
for (const app of apps) {
  try {
    // 1. Orientation flip, phone and tablet, there and back.
    for (const [a, b] of [['phone', 'phone-land'], ['tablet', 'tablet-land']]) {
      const { ctx, page } = await open(browser, app, vp(a));
      for (const step of [vp(b), vp(a)]) {
        await page.setViewportSize({ width: step.w, height: step.h });
        await page.waitForTimeout(500);
        check(`${app} ${a}->${step.name}`, 'no horizontal overflow after rotate', (await page.evaluate(overflow)) <= 1, String(await page.evaluate(overflow)));
      }
      await ctx.close();
    }

    // 2. Reduced motion: no infinite CSS animations may keep running.
    {
      const { ctx, page } = await open(browser, app, vp('phone'), { reducedMotion: 'reduce' });
      const running = await page.evaluate(() => document.getAnimations().filter((x) => x.playState === 'running' && x.effect?.getComputedTiming().iterations === Infinity).map((x) => x.animationName || x.constructor.name));
      check(`${app} reduced-motion`, 'no looping animation runs', running.length === 0, [...new Set(running)].slice(0, 4).join(','));
      await ctx.close();
    }

    // 3. Text scaling to 200% (browser "large text"): content must reflow, not overflow.
    for (const n of ['phone', 'laptop']) {
      const { ctx, page } = await open(browser, app, vp(n));
      await page.addStyleTag({ content: 'html{font-size:200% !important}' });
      await page.waitForTimeout(400);
      const o = await page.evaluate(overflow);
      check(`${app} ${n} text 200%`, 'no horizontal overflow', o <= 1, String(o));
      await ctx.close();
    }

    // 4. System colour scheme is honoured (light and dark both render without overflow).
    for (const scheme of ['light', 'dark']) {
      const { ctx, page } = await open(browser, app, vp('phone'), { colorScheme: scheme });
      check(`${app} ${scheme} scheme`, 'no horizontal overflow', (await page.evaluate(overflow)) <= 1);
      await ctx.close();
    }

    // 5. Print: the page must fit an A4 width.
    {
      const { ctx, page } = await open(browser, app, vp('laptop'));
      await page.emulateMedia({ media: 'print' });
      await page.setViewportSize({ width: 794, height: 1123 });
      await page.waitForTimeout(300);
      check(`${app} print`, 'fits A4 width', (await page.evaluate(overflow)) <= 2, String(await page.evaluate(overflow)));
      await ctx.close();
    }
  } catch (e) {
    failures.push(`${ENGINE} ${app}: harness error [${String(e.message).split('\n')[0]}]`);
  }
}

// 6. Safe areas (notch, rounded corners, home bar): viewport-fit=cover must be paired with env(safe-area-inset-*) on fixed bars.
for (const app of ['storefront', 'admin', 'ayini']) {
  const dir = path.join(ROOT, app);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const css = fs.readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  check(app, 'viewport-fit=cover set', /viewport-fit=cover/.test(html));
  check(app, 'safe-area-inset used for fixed bars', /env\(safe-area-inset-bottom/.test(css) && /env\(safe-area-inset-top|env\(safe-area-inset-left/.test(css), 'env(safe-area-inset-*) missing');
}

await browser.close();
srv.close();
report(`behaviour (${ENGINE})`, passes, failures);
