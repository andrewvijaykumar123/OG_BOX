#!/usr/bin/env node
'use strict';
/* Device compatibility (mobile, foldable, landscape phone, tablet, laptop, desktop, Smart TV 1080p/4K)
   + PWA audit (manifest, icons, meta tags, SW SHELL completeness, SW registration & offline shell)
   for both Storefront and Admin.
   Usage: node tests/e2e/device-pwa-audit.mjs (run from og-box/) */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function mod(name) {
  try { return require(name); } catch { /* fall through */ }
  return require(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', name));
}
const { chromium } = mod('playwright-core');

const ROOT = path.resolve(process.cwd());
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml'
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let file = path.join(ROOT, urlPath.replace(/^\/+/, '') || 'index.html');
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, 'localhost', r));
const base = `http://localhost:${server.address().port}`;

const DEVICES = [
  { name: 'foldable-320',  w: 320,  h: 568,  mobile: true,  coarse: true },
  { name: 'phone-port',    w: 390,  h: 844,  mobile: true,  coarse: true },
  { name: 'phone-land',    w: 844,  h: 390,  mobile: true,  coarse: true },
  { name: 'tablet-port',   w: 768,  h: 1024, mobile: true,  coarse: true },
  { name: 'tablet-land',   w: 1024, h: 768,  mobile: false, coarse: true },
  { name: 'laptop-1280',   w: 1280, h: 800,  mobile: false, coarse: false },
  { name: 'desktop-1440',  w: 1440, h: 900,  mobile: false, coarse: false },
  { name: 'tv-1080p',      w: 1920, h: 1080, mobile: false, coarse: false },
  { name: 'tv-4k',         w: 3840, h: 2160, mobile: false, coarse: false },
];

const results = [];
let failures = 0;
function check(app, scope, name, ok, detail = '') {
  if (!ok) failures++;
  results.push({ app, scope, name, ok, detail });
}

function pngSize(buf) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
}

async function auditPWA(app) {
  const dir = path.join(ROOT, app);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  check(app, 'pwa-html', 'viewport-fit=cover', /<meta[^>]+name=["']viewport["'][^>]+viewport-fit=cover/i.test(html));
  check(app, 'pwa-html', 'theme-color meta', /<meta[^>]+name=["']theme-color["']/i.test(html));
  check(app, 'pwa-html', 'apple-touch-icon', /<link[^>]+rel=["']apple-touch-icon["']/i.test(html));
  check(app, 'pwa-html', 'manifest link', /<link[^>]+rel=["']manifest["']/i.test(html));

  const mPath = path.join(dir, 'manifest.webmanifest');
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(mPath, 'utf8')); } catch (e) { /* */ }
  check(app, 'pwa-manifest', 'valid JSON', !!manifest);
  if (manifest) {
    check(app, 'pwa-manifest', 'name & short_name', !!(manifest.name && manifest.short_name));
    check(app, 'pwa-manifest', 'start_url & scope', !!(manifest.start_url && manifest.scope));
    check(app, 'pwa-manifest', 'display standalone', manifest.display === 'standalone');
    check(app, 'pwa-manifest', 'theme & background color', !!(manifest.theme_color && manifest.background_color));
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const has192 = icons.some((i) => i.sizes === '192x192');
    const has512 = icons.some((i) => i.sizes === '512x512');
    check(app, 'pwa-manifest', 'has 192 & 512 icons', has192 && has512);
    for (const ic of icons) {
      const f = path.join(dir, ic.src);
      const exists = fs.existsSync(f);
      const sz = exists ? pngSize(fs.readFileSync(f)) : null;
      const [ew, eh] = String(ic.sizes || '').split('x').map(Number);
      check(app, 'pwa-icon', ic.src, exists && sz && sz.w === ew && sz.h === eh, sz ? `${sz.w}x${sz.h}` : 'missing');
    }
  }

  // Check sw.js SHELL files exist & check HTML local CSS/JS assets are in SHELL
  const swSrc = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8');
  const shellMatch = swSrc.match(/const SHELL = \[([\s\S]*?)\];/);
  const shellItems = shellMatch ? [...shellMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
  const missingShell = shellItems.filter((item) => {
    if (item === './') return false;
    if (app === 'admin' && item === 'invoicepdf.js') return false;
    return !fs.existsSync(path.join(dir, item));
  });
  check(app, 'pwa-sw', 'all SHELL entries exist', missingShell.length === 0, missingShell.join(', '));

  const htmlAssets = [
    ...[...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]+href=["']([^"']+)["']/gi)].map((m) => m[1].split('?')[0]),
    ...[...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1].split('?')[0]),
  ].filter((u) => !/^https?:|^\/\//.test(u));
  const uncachedAssets = htmlAssets.filter((a) => !shellItems.includes(a));
  check(app, 'pwa-sw', 'all index.html local assets in SHELL', uncachedAssets.length === 0, uncachedAssets.join(', '));

  const pwaJs = fs.readFileSync(path.join(dir, 'pwa.js'), 'utf8');
  check(app, 'pwa-sw', 'pwa.js allows https or localhost', /localhost|127\.0\.0\.1/.test(pwaJs) || /https:/.test(pwaJs), pwaJs.trim());
}

await auditPWA('storefront');
await auditPWA('admin');

const browser = await chromium.launch({ channel: 'msedge', headless: true });

// 1) Layout & device compatibility across all 9 devices for Storefront & Admin
for (const app of ['storefront', 'admin']) {
  for (const d of DEVICES) {
    const ctx = await browser.newContext({
      viewport: { width: d.w, height: d.h },
      isMobile: d.mobile,
      hasTouch: d.coarse,
    });
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    await page.goto(`${base}/${app}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(450);

    const metrics = await page.evaluate((dev) => {
      const root = document.documentElement;
      const body = document.body;
      const overflowX = root.scrollWidth > window.innerWidth + 1;
      const htmlFs = parseFloat(getComputedStyle(root).fontSize);

      // Check topbar / header elements aren't clipped or overlapping horizontally
      const header = document.querySelector('header, .topbar, .bar');
      const hRect = header ? header.getBoundingClientRect() : null;
      const headerFit = !hRect || (hRect.right <= window.innerWidth + 1 && hRect.left >= -1);

      // Check main content container doesn't stretch ridiculously on ultra-wide / TV
      const main = document.querySelector('.menu-wrap, .signature, .lock-card, .app > .main, .shell');
      const mRect = main ? main.getBoundingClientRect() : null;
      const centeredOnTV = dev.w < 1920 || !mRect || mRect.width <= window.innerWidth * 0.92;

      // Check visible interactive controls for touch target size on coarse devices & viewport bounds
      const undersized = [];
      const clipped = [];
      for (const el of document.querySelectorAll('button, a, [role="button"], input, select')) {
        const st = getComputedStyle(el);
        if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > window.innerWidth + 2 || r.left < -2) {
          // ignore elements inside horizontally scrollable containers
          let p = el.parentElement;
          let inScroll = false;
          while (p) {
            const ps = getComputedStyle(p);
            if ((ps.overflowX === 'auto' || ps.overflowX === 'scroll') && p.scrollWidth > p.clientWidth) { inScroll = true; break; }
            p = p.parentElement;
          }
          if (!inScroll) clipped.push(`${el.tagName}.${el.className || el.id}(${Math.round(r.left)}..${Math.round(r.right)}/${window.innerWidth})`);
        }
        if (dev.coarse && (el.matches('button, [role="button"], .icon-btn, .brand'))) {
          if (r.width < 36 || r.height < 36) {
            undersized.push(`${el.tagName}.${el.className || el.id}(${Math.round(r.width)}x${Math.round(r.height)})`);
          }
        }
      }

      return { overflowX, scrollW: root.scrollWidth, innerW: window.innerWidth, htmlFs, headerFit, centeredOnTV, mainW: mRect ? Math.round(mRect.width) : 0, undersized: undersized.slice(0, 5), clipped: clipped.slice(0, 5) };
    }, d);

    check(app, d.name, 'no-pageerror', pageErrors.length === 0, pageErrors.join('; '));
    check(app, d.name, 'no-overflow-x', !metrics.overflowX, `${metrics.scrollW} > ${metrics.innerW}`);
    check(app, d.name, 'header-fits', metrics.headerFit);
    check(app, d.name, 'no-clipped-controls', metrics.clipped.length === 0, metrics.clipped.join(', '));
    if (d.coarse) {
      check(app, d.name, 'touch-targets>=36px', metrics.undersized.length === 0, metrics.undersized.join(', '));
    }
    if (d.w >= 1920) {
      check(app, d.name, 'tv-root-font-scaled', metrics.htmlFs >= 20, `htmlFs=${metrics.htmlFs}`);
      check(app, d.name, 'tv-container-constrained', metrics.centeredOnTV, `mainW=${metrics.mainW}/${d.w}`);
    }

    // Keyboard / D-pad focus visibility check on TV & desktop
    if (d.w >= 1280) {
      await page.keyboard.press('Tab');
      const focusOk = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return false;
        const st = getComputedStyle(el);
        const parentSt = el.closest('.pw') ? getComputedStyle(el.closest('.pw')) : null;
        return st.outlineStyle !== 'none' || st.boxShadow !== 'none' || (parentSt && parentSt.boxShadow !== 'none');
      });
      check(app, d.name, 'keyboard-focus-visible', focusOk);
    }

    await ctx.close();
  }
}

// 2) Storefront Cart Drawer & Modal fit on smallest & landscape phone
for (const d of [DEVICES[0], DEVICES[2]]) {
  const ctx = await browser.newContext({ viewport: { width: d.w, height: d.h }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.goto(`${base}/storefront/`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(400);
  const cartBtn = page.locator('#cartBtn');
  if (await cartBtn.count()) {
    await cartBtn.click();
    await page.waitForTimeout(250);
    const drawerFit = await page.evaluate(() => {
      const dr = document.querySelector('#cartDrawer');
      if (!dr) return true;
      const r = dr.getBoundingClientRect();
      return r.width <= window.innerWidth + 1 && r.height <= window.innerHeight + 1;
    });
    check('storefront', d.name, 'cart-drawer-fits', drawerFit);
  }
  await ctx.close();
}

// 3) Live SW registration & offline shell test (Storefront & Admin)
for (const app of ['storefront', 'admin']) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto(`${base}/${app}/`, { waitUntil: 'load' });
  await page.waitForTimeout(600);
  const swReg = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return { supported: false };
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 5000))]);
    return { supported: true, active: !!(reg && reg.active), scope: reg?.scope || '' };
  });
  check(app, 'pwa-live', 'sw-registered-on-localhost', swReg.active, JSON.stringify(swReg));

  if (swReg.active) {
    await page.waitForTimeout(300);
    await ctx.setOffline(true);
    let offlineOk = false;
    try {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
      await page.waitForTimeout(300);
      offlineOk = await page.evaluate(() => document.body && document.body.innerHTML.trim().length > 100);
    } catch { offlineOk = false; }
    check(app, 'pwa-live', 'offline-shell-renders', offlineOk);
  }
  await ctx.close();
}

await browser.close();
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`DEVICE+PWA AUDIT: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
for (const f of failed) {
  console.log(`FAIL [${f.app}] ${f.scope} :: ${f.name}${f.detail ? ' -> ' + f.detail : ''}`);
}
process.exit(failed.length ? 1 : 0);
