#!/usr/bin/env node
'use strict';
/* Layout + visual audit: every app × viewport × theme, asserting there is no horizontal
   overflow, no occluded control, no clipped content, no undersized touch target, the hero cube
   is centred, the rail/sheet breakpoints behave, and the ribbon art is visible.
   Usage: node tests/layout/audit.mjs [--quick] */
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
const QUICK = process.argv.includes('--quick');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('no'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const VIEWPORTS = QUICK
  ? [{ name: 'phone', w: 390, h: 844, mobile: true }, { name: 'desktop', w: 1280, h: 800, mobile: false }]
  : [
      { name: 'phone-sm', w: 360, h: 740, mobile: true },
      { name: 'phone', w: 390, h: 844, mobile: true },
      { name: 'tablet', w: 768, h: 1024, mobile: true },
      { name: 'laptop', w: 1024, h: 768, mobile: false },
      { name: 'desktop', w: 1280, h: 800, mobile: false },
      { name: 'wide', w: 1440, h: 900, mobile: false },
      { name: 'phone-xs', w: 320, h: 568, mobile: true },
      { name: 'fold-cover', w: 280, h: 653, mobile: true },
      { name: 'phone-land', w: 844, h: 390, mobile: true },
      { name: 'tablet-land', w: 1180, h: 820, mobile: true },
      { name: 'ipad-pro', w: 1024, h: 1366, mobile: true },
      { name: 'fullhd', w: 1920, h: 1080, mobile: false },
      { name: 'ultrawide', w: 2560, h: 1080, mobile: false }
    ];

/* This function runs inside the page. Keep it self-contained. */
function auditInPage(vp) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail: detail || '' });
  const de = document.documentElement;
  const px = (n) => Math.round(n * 10) / 10;

  add('no horizontal overflow', de.scrollWidth <= de.clientWidth + 1, `${de.scrollWidth} vs ${de.clientWidth}`);

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 8 && r.height > 8 && s.visibility !== 'hidden' && s.display !== 'none' && !el.closest('[inert]')
      && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
  };
  const inter = [...document.querySelectorAll('a[href],button,input,select,textarea')].filter(visible);
  const occluded = [];
  for (const el of inter) {
    const r = el.getBoundingClientRect();
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
    const cy = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
    const hit = document.elementFromPoint(cx, cy);
    if (!hit) continue;
    if (hit !== el && !el.contains(hit) && !hit.contains(el)) occluded.push(`${el.id || el.className || el.tagName} under ${hit.className || hit.tagName}`);
  }
  add('controls not occluded', occluded.length === 0, occluded.slice(0, 3).join(' ; '));

  if (vp.mobile) {
    const small = [...document.querySelectorAll('.btn,.icon-btn,.add,.chip,.step button,.cart-btn,#chips button,a[href]')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (r.height < 40 || r.width < 40); })
      .map((el) => `${el.id || el.className || el.tagName} ${px(el.getBoundingClientRect().width)}x${px(el.getBoundingClientRect().height)}`);
    add('touch targets >= 40px', small.length === 0, small.slice(0, 4).join(' ; '));
  }

  const clipped = [...document.querySelectorAll('.card,.lock-card,.modal-card,.toast,.kpi,.panel,.cat-head,.hero-inner')]
    .filter((el) => { const s = getComputedStyle(el); return (s.overflow === 'hidden' || s.overflowX === 'hidden') && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2; })
    .map((el) => String(el.className).split(' ')[0]);
  add('no clipped content', clipped.length === 0, clipped.slice(0, 3).join(' ; '));

  return out;
}

/* Component-specific invariants, also evaluated inside the page. */
function componentsInPage(kind) {
  const out = [];
  const add = (name, ok, detail) => out.push({ name, ok, detail: detail || '' });
  const w = innerWidth;
  if (kind === 'storefront') {
    const layer = document.querySelector('.hero-grid .float-layer');
    const cube = document.querySelector('.hero-grid .float-layer .ogbox3d');
    add('hero art column present', !!layer, layer ? '' : 'missing');
    if (layer && cube) {
      const l = layer.getBoundingClientRect(), c = cube.getBoundingClientRect();
      const dx = Math.round(c.left + c.width / 2 - (l.left + l.width / 2));
      const dy = Math.round(c.top + c.height / 2 - (l.top + l.height / 2));
      add('hero cube centred in its column', Math.abs(dx) < 12 && Math.abs(dy) < 12, `${dx},${dy}`);
    }
    const chips = document.querySelector('.chips');
    const dir = chips ? getComputedStyle(chips).flexDirection : '';
    add(w >= 1280 ? 'category rail vertical at >=1280' : 'chips horizontal below 1280', w >= 1280 ? dir === 'column' : dir !== 'column', dir);
    const art = document.querySelector('.mq-item b');
    add('ribbon art visible', !!art && getComputedStyle(art).display !== 'none', art ? getComputedStyle(art).display : 'none');
    const em = document.querySelector('h1 em');
    add('headline bleeds for italic overhang', !!em && parseFloat(getComputedStyle(em).paddingRight) > 0, em ? getComputedStyle(em).paddingRight : 'none');
    const skel = document.querySelectorAll('.skeleton-grid').length;
    add('skeleton replaced by cards', skel === 0, String(skel));
    add('menu rendered', document.querySelectorAll('.card').length > 0, String(document.querySelectorAll('.card').length));
    if (w <= 720) {
      const d = document.querySelector('#cartDrawer');
      add('drawer becomes a bottom sheet', !!d && parseFloat(getComputedStyle(d).borderTopLeftRadius) >= 8, d ? getComputedStyle(d).borderTopLeftRadius : 'none');
    }
    const mq = document.querySelector('.marquee');
    if (mq) {
      const s = getComputedStyle(mq);
      const mask = s.maskImage || s.webkitMaskImage || 'none';
      add('ribbon mouth is masked', mask !== 'none', mask === 'none' ? 'none' : 'set');
    }
  } else {
    const card = document.querySelector('.lock-card');
    add('lock card present', !!card, card ? '' : 'missing');
    if (card) {
      const r = card.getBoundingClientRect();
      add('lock card fits the viewport', r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1, `${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth}`);
    }
    const inputs = [...document.querySelectorAll('.pw')];
    add('console inputs are 3rem', inputs.length > 0 && inputs.every((i) => Math.round(i.getBoundingClientRect().height) === Math.round(3 * parseFloat(getComputedStyle(document.documentElement).fontSize))), inputs.map((i) => Math.round(i.getBoundingClientRect().height)).join(','));
  }
  return out;
}

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const failures = [];
const passes = [];
for (const app of ['storefront', 'admin']) {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, isMobile: vp.mobile, hasTouch: vp.mobile, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/firebase|firestore|Failed to fetch|ERR_|network/i.test(m.text())) errs.push(m.text()); });
    const tag = `${app} ${vp.name} ${vp.w}x${vp.h}`;
    try {
      await page.goto(`${base}/${app}/index.html`, { waitUntil: 'load', timeout: 45000 });
      await page.waitForTimeout(app === 'storefront' ? 2600 : 1500);
      const run = async (label) => {
        const res = [...(await page.evaluate(auditInPage, vp)), ...(await page.evaluate(componentsInPage, app))];
        for (const r of res) (r.ok ? passes : failures).push(`${tag} ${label}: ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
        if (errs.length) failures.push(`${tag} ${label}: console errors [${errs.slice(0, 2).join(' | ')}]`);
        else passes.push(`${tag} ${label}: no console errors`);
        errs.length = 0;
      };
      await run('dark');
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.waitForTimeout(250);
      await run('light');
      await page.screenshot({ path: path.join(ROOT, 'tests/reports/layout', `${app}-${vp.name}.png`) });
    } catch (e) {
      failures.push(`${tag}: harness error [${String(e.message).split('\n')[0]}]`);
    }
    await ctx.close();
  }
}
await browser.close();
server.close();

for (const f of failures) console.log('FAIL  ' + f);
console.log(`\n${passes.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
