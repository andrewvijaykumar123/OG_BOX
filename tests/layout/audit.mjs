#!/usr/bin/env node
'use strict';
/* Layout + visual audit: every app × viewport × theme, asserting there is no horizontal
   overflow, no occluded control, no clipped content, no undersized touch target, the hero cube
   is centred, the rail/sheet breakpoints behave, and the ribbon art is visible.
   Usage: node tests/layout/audit.mjs [--quick] */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { launch, contextOptions, select, parseArgs } from '../devices.mjs';
import { ayiniLogin, ayiniUp } from '../static.mjs';

const ROOT = path.resolve(process.cwd());
const ARGS = parseArgs();
const ENGINE = ARGS.engine || 'chromium';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('no'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    let body = buf;
    // WebKit upgrades even 127.0.0.1 to https under this CSP directive; strip it for the local test server only.
    if (ENGINE === 'webkit' && path.extname(file) === '.html') body = Buffer.from(String(buf).replace(/upgrade-insecure-requests;?\s*/g, ''));
    res.end(body);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const VIEWPORTS = select({ quick: ARGS.quick, engine: ENGINE, cls: ARGS.cls });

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
    if (hit !== el && !el.contains(hit) && !hit.contains(el)) {
      // A fixed bottom bar over a scrollable page only covers content that can be scrolled clear of it.
      let fx = hit;
      while (fx && fx !== document.body && getComputedStyle(fx).position !== 'fixed') fx = fx.parentElement;
      if (fx && fx !== document.body && de.scrollHeight > innerHeight + 1) continue;
      occluded.push(`${el.id || el.className || el.tagName} under ${String(hit.className?.baseVal ?? hit.className) || hit.tagName}`);
    }
  }
  add('controls not occluded', occluded.length === 0, occluded.slice(0, 3).join(' ; '));

  if (vp.mobile) {
    const small = [...document.querySelectorAll('.btn,.icon-btn,.add,button.chip,.step button,.cart-btn,#chips button,a[href]')]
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
  } else if (kind === 'ayini') {
    const shell = document.querySelector('.shell');
    add('ayini shell present', !!shell, shell ? '' : 'missing');
    add('view content rendered', !!document.querySelector('[data-view]') && document.querySelector('[data-view]').children.length > 0, '');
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

const AYINI_VIEWS = ['overview', 'brands', 'brands/spice-route', 'compare', 'alerts', 'usage', 'billing', 'comms', 'team', 'audit', 'settings',
  ...['life', 'ent', 'pol', 'cfg', 'sec', 'br', 'menu', 'sup'].map((x) => `brands/spice-route/control?tab=${x}`)];
const ayiniUp_ = await ayiniUp();

/* Admin tabs (ids from admin/index.html). The tabs are behind a login, so they are shown by forcing the class. */
const ADMIN_TABS = ['orders', 'counter', 'deliveries', 'analytics', 'menu', 'history', 'feedback', 'events', 'perks', 'coupons', 'settings'];

const browser = await launch(ENGINE);
const failures = [];
const passes = [];
const apps = (ARGS.apps || ['storefront', 'admin', 'ayini']).filter((a) => a !== 'ayini' || ayiniUp_);
if (!ayiniUp_ && (!ARGS.apps || ARGS.apps.includes('ayini'))) console.log(`SKIP  ayini (dev server not reachable; start platform/scripts/dev-server.js)`);
for (const app of apps) {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext(contextOptions(vp, ENGINE));
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/firebase|firestore|Failed to fetch|ERR_|network/i.test(m.text())) errs.push(m.text()); });
    const tag = `${ENGINE} ${app} ${vp.name} ${vp.w}x${vp.h}`;
    try {
      const run = async (label, kind = app) => {
        const res = [...(await page.evaluate(auditInPage, vp)), ...(await page.evaluate(componentsInPage, kind))];
        for (const r of res) (r.ok ? passes : failures).push(`${tag} ${label}: ${r.name}${r.detail ? ` [${r.detail}]` : ''}`);
        if (errs.length) failures.push(`${tag} ${label}: console errors [${errs.slice(0, 2).join(' | ')}]`);
        else passes.push(`${tag} ${label}: no console errors`);
        errs.length = 0;
      };
      const before = failures.length;
      if (app === 'ayini') {
        await ayiniLogin(page);
        for (const theme of ['dark', 'light']) {
          await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
          for (const v of AYINI_VIEWS) {
            await page.evaluate((h) => { location.hash = `/${h}`; }, v);
            await page.waitForTimeout(700);
            await run(`${theme} ${v}`, 'ayini');
          }
        }
      } else {
        await page.goto(`${base}/${app}/index.html`, { waitUntil: 'load', timeout: 45000 });
        await page.waitForTimeout(app === 'storefront' ? 2600 : 1500);
        // The brand splash fades out over the first frames; on slow (4K / WebKit) renders it is still translucent at 1.5 s.
        await page.waitForFunction(() => { const s = document.getElementById('ogsplash'); return !s || getComputedStyle(s).visibility === 'hidden'; }, null, { timeout: 10000 }).catch(() => {});
        await run('dark');
        await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
        await page.waitForTimeout(250);
        await run('light');
      }
      if (failures.length > before) await page.screenshot({ path: path.join(ROOT, 'tests/reports/layout', `${ENGINE}-${app}-${vp.name}.png`) });
    } catch (e) {
      failures.push(`${tag}: harness error [${String(e.message).split('\n')[0]}]`);
    }
    await ctx.close();
  }
}
await browser.close();
server.close();

const grouped = new Map();
for (const f of failures) {
  const k = f.replace(/ (dark|light) \S+?:/, ' $1:').replace(/\[.*\]$/, '').trim();
  const g = grouped.get(k) || { n: 0, ex: f };
  g.n++;
  grouped.set(k, g);
}
for (const [k, g] of grouped) console.log(`FAIL  x${g.n} ${g.ex}`);
console.log(`\n${passes.length} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
