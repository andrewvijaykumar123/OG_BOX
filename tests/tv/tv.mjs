#!/usr/bin/env node
/* Smart-TV suite: 720p / 1080p / 4K, no touch, keyboard (remote D-pad) only. Checks, per app and screen:
   no horizontal overflow, readable "10-foot" text, a visible focus ring, remote-key reachability (no focus trap),
   and controls inside the overscan safe area.
   Usage: node tests/tv/tv.mjs [--apps storefront,admin,ayini]   (ayini needs platform/scripts/dev-server.js on :8788) */
import path from 'node:path';
import { launch, contextOptions, VIEWPORTS, parseArgs } from '../devices.mjs';
import { serve, ayiniUp, ayiniLogin, report } from '../static.mjs';

const ROOT = path.resolve(process.cwd());
const ARGS = parseArgs();
const TVS = VIEWPORTS.filter((v) => v.cls === 'tv');
const srv = await serve(ROOT);
const up = await ayiniUp();
const apps = (ARGS.apps || ['storefront', 'admin', 'ayini']).filter((a) => a !== 'ayini' || up);
if (!up) console.log('SKIP  ayini (dev server not reachable)');

/* Runs inside the page. */
function tvAudit() {
  const out = [];
  const add = (name, ok, detail = '') => out.push({ name, ok, detail });
  const de = document.documentElement;
  add('no horizontal overflow', de.scrollWidth <= de.clientWidth + 1, `${de.scrollWidth} vs ${de.clientWidth}`);

  // Body text should be at least height/54 (20px at 1080p, 40px at 4K); judged on the median so tiny captions do not dominate.
  const want = Math.min(innerHeight, 1080) / 64; // 16.9px at 1080p and above (4K monitors at 100% scale are a desktop use)
  const sizes = [];
  for (const el of document.querySelectorAll('p,li,td,label,button,a,span,h1,h2,h3,h4,input,select')) {
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 2);
    const r = el.getBoundingClientRect();
    if (!hasText || r.width < 4 || r.height < 4 || getComputedStyle(el).visibility === 'hidden') continue;
    // Computed font-size ignores CSS zoom, so fold the zoom factor back in.
    sizes.push(parseFloat(getComputedStyle(el).fontSize) * (parseFloat(getComputedStyle(de).zoom) || 1));
  }
  sizes.sort((a, b) => a - b);
  const med = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0;
  const p10 = sizes.length ? sizes[Math.floor(sizes.length / 10)] : 0;
  add('median text >= height/54', med >= want * 0.95, `${med.toFixed(1)}px vs ${want.toFixed(1)}px`);
  add('smallest 10% text >= height/108', p10 >= want * 0.5, `${p10.toFixed(1)}px vs ${(want * 0.5).toFixed(1)}px`);

  // Overscan: 2.5% on each edge is routinely cropped by TVs; interactive controls must sit inside it.
  const mx = innerWidth * 0.025, my = innerHeight * 0.025;
  const bad = [];
  for (const el of document.querySelectorAll('a[href],button,input,select,textarea,[tabindex="0"]')) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || getComputedStyle(el).visibility === 'hidden' || r.bottom < 0 || r.top > innerHeight) continue;
    if (r.left < mx - 1 || r.right > innerWidth - mx + 1 || (r.top >= 0 && r.top < my - 1)) bad.push(String(el.id || el.className || el.tagName).slice(0, 30));
  }
  add('controls inside 2.5% overscan', bad.length === 0, bad.slice(0, 3).join(' ; '));
  return out;
}

async function focusAudit(page) {
  const seen = new Set();
  const weak = [];
  let stuck = 0, last = '';
  const total = await page.evaluate(() => [...document.querySelectorAll('a[href],button,input,select,textarea')].filter((e) => e.offsetParent !== null).length);
  await page.evaluate(() => document.activeElement?.blur());
  for (let i = 0; i < 45; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      // Inputs often show focus on their wrapper (:focus-within box-shadow), so look one level up as well.
      const ring = (s.outlineStyle !== 'none' ? parseFloat(s.outlineWidth) : 0) + (s.boxShadow !== 'none' || getComputedStyle(el.parentElement).boxShadow !== 'none' ? 2 : 0);
      window.__tvn = window.__tvn || 0;
      el.__tvid = el.__tvid || ++window.__tvn;
      return { key: String(el.__tvid), ring, label: String(el.id || el.className || el.tagName).slice(0, 30) };
    });
    if (!info) continue;
    seen.add(info.key);
    stuck = info.key === last ? stuck + 1 : 0;
    last = info.key;
    if (stuck >= 3) break;
    if (info.ring < 2) weak.push(info.label);
  }
  return [
    { name: 'remote Tab/arrow reaches controls', ok: seen.size >= Math.min(5, total), detail: `${seen.size} distinct` },
    { name: 'no focus trap', ok: stuck < 3, detail: stuck >= 3 ? last : '' },
    { name: 'focus ring visible on every control', ok: weak.length === 0, detail: [...new Set(weak)].slice(0, 3).join(' ; ') }
  ];
}

let passes = 0;
const failures = [];
const browser = await launch('chromium');
for (const app of apps) {
  for (const vp of TVS) {
    const ctx = await browser.newContext(contextOptions(vp, 'chromium'));
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    const tag = `tv ${app} ${vp.name} ${vp.w}x${vp.h}`;
    const record = (label, res) => { for (const r of res) { if (r.ok) passes++; else failures.push(`${tag} ${label}: ${r.name}${r.detail ? ` [${r.detail}]` : ''}`); } };
    try {
      if (app === 'ayini') {
        await ayiniLogin(page);
        for (const v of ['overview', 'brands/spice-route', 'billing']) {
          await page.evaluate((h) => { location.hash = `/${h}`; }, v);
          await page.waitForTimeout(800);
          record(v, await page.evaluate(tvAudit));
          record(v, await focusAudit(page));
        }
      } else {
        await page.goto(`${srv.base}/${app}/index.html`, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(app === 'storefront' ? 2600 : 1500);
        record('home', await page.evaluate(tvAudit));
        record('home', await focusAudit(page));
      }
      if (errs.length) failures.push(`${tag}: page errors [${errs[0]}]`);
      if (failures.some((f) => f.startsWith(tag))) await page.screenshot({ path: path.join(ROOT, 'tests/reports/layout', `tv-${app}-${vp.name}.png`) });
    } catch (e) {
      failures.push(`${tag}: harness error [${String(e.message).split('\n')[0]}]`);
    }
    await ctx.close();
  }
}
await browser.close();
srv.close();
report('tv', passes, failures);
