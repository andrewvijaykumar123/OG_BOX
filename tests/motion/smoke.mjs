#!/usr/bin/env node
'use strict';
/* Local motion smoke test: proves the v2 runtime is the only animation owner.
   Serves the two static apps over http, drives Edge with playwright-core, and asserts
   no stale asset references, one progress bar, one reveal, one fly per add, brand tokens,
   and that reduced motion never hides content.
   Usage: node tests/motion/smoke.mjs */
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
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, url.replace(/^\/+/, '') || 'index.html');
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('nope'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu', '--no-first-run'] });
const results = [];
const accents = {};
const probes = {};
const ok = (name, pass, extra = '') => results.push({ name, pass, extra });
async function open(app, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, ...opts });
  const page = await ctx.newPage();
  const missing = [];
  const errors = [];
  page.on('response', (r) => { if (r.status() === 404 && r.url().startsWith(base)) missing.push(r.url().replace(base, '')); });
  page.on('pageerror', (e) => errors.push(String(e.message)));
  page.on('crash', () => errors.push('PAGE CRASHED'));
  page.on('console', (m) => { if (m.type() === 'error' && !/firebase|firestore|network|Failed to fetch|ERR_/i.test(m.text())) errors.push(m.text()); });
  try {
    await page.goto(`${base}/${app}/index.html`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(2500);
  } catch (e) {
    errors.push('NAV: ' + String(e.message).split('\n')[0]);
  }
  return { page, ctx, missing, errors };
}

for (const app of ['storefront', 'admin']) {
  const { page, missing, errors } = await open(app);
  ok(`${app}: no missing local assets`, missing.length === 0, missing.join(', '));
  ok(`${app}: no page errors`, errors.length === 0, errors.join(' | '));
  const state = await page.evaluate(() => ({
    v: window.LHM && window.LHM.v,
    bars: document.querySelectorAll('#ogprogress').length,
    motion: document.documentElement.dataset.motion,
    js: document.documentElement.classList.contains('og-js'),
    flow: getComputedStyle(document.documentElement).getPropertyValue('--og-flow').trim(),
    accent2: getComputedStyle(document.documentElement).getPropertyValue('--accent2').trim(),
    rmd: getComputedStyle(document.documentElement).getPropertyValue('--r-md').trim(),
    elev: getComputedStyle(document.documentElement).getPropertyValue('--shadow-lg').trim(),
    icons: ['i-clock', 'i-phone', 'i-plus', 'i-check', 'i-list', 'i-star'].filter((id) => !!document.getElementById(id)).length,
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    mq: document.querySelectorAll('.mq-item').length,
    mqIco: (() => { const b = document.querySelector('.mq-item b'); return b ? getComputedStyle(b).display : 'none'; })(),
    aur: (() => { const i = document.querySelector('.aurora i'); return i ? getComputedStyle(i).animationName : 'none'; })(),
    // Synthetic controls measured in-page, so the two apps can be compared value-for-value.
    probe: (() => {
      const host = document.createElement('div');
      host.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden';
      host.innerHTML = '<button class="btn">x</button><div class="card"></div><div class="search"></div><div class="toast"></div><div class="icon-btn"></div><span class="tag"></span><div class="drawer"></div>';
      document.body.appendChild(host);
      const m = (sel, props) => { const el = host.querySelector(sel); const cs = getComputedStyle(el); return props.map((p) => cs[p]).join('|'); };
      const probe = {
        btn: m('.btn', ['paddingTop', 'paddingLeft', 'fontSize', 'borderTopLeftRadius', 'minHeight']),
        card: m('.card', ['borderTopLeftRadius']),
        search: m('.search', ['height', 'borderTopLeftRadius']),
        toast: m('.toast', ['borderTopLeftRadius']),
        tag: m('.tag', ['borderTopLeftRadius']),
        iconBtn: m('.icon-btn', ['width', 'height', 'borderTopLeftRadius']),
        drawer: m('.drawer', ['borderTopLeftRadius']),
        tokens: (() => {
          const root = document.documentElement;
          const was = root.dataset.theme;
          const wasSkin = root.dataset.skin;
          delete root.dataset.skin;
          const read = () => ['--accent', '--accent2', '--og-flow', '--r-md', '--fs-display']
            .map((v) => getComputedStyle(root).getPropertyValue(v).trim()).join('|');
          root.dataset.theme = 'dark'; const dark = read();
          root.dataset.theme = 'light'; const light = read();
          root.dataset.theme = was || 'dark';
          if (wasSkin) root.dataset.skin = wasSkin;
          return dark + '::' + light;
        })(),
        defaultPalette: (() => {
          const root = document.documentElement;
          const wasSkin = root.dataset.skin;
          delete root.dataset.skin;
          const cs = getComputedStyle(root);
          const out = {
            flow: cs.getPropertyValue('--og-flow').trim(),
            accent2: cs.getPropertyValue('--accent2').trim(),
            accent: cs.getPropertyValue('--accent').trim(),
            skin: wasSkin || 'ember'
          };
          if (wasSkin) root.dataset.skin = wasSkin;
          return out;
        })()
      };
      host.remove();
      return probe;
    })(),
    hide: typeof (window.LHM && window.LHM.hide),
    num: typeof (window.LHM && window.LHM.num),
    hidden: [...document.querySelectorAll('.reveal,.cat,.signature')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.bottom < 0 || r.top > innerHeight) return false; // below the fold: correctly not revealed yet
      const s = getComputedStyle(el);
      return s.opacity === '0' || (s.clipPath !== 'none' && s.clipPath.includes('100%'));
    }).length
  }));
  ok(`${app}: LHM v2 loaded once`, state.v === 2, String(state.v));
  ok(`${app}: exactly one progress bar`, state.bars === 1, String(state.bars));
  ok(`${app}: motion preference applied`, state.motion === 'on' && state.js, `${state.motion}/${state.js}`);
  const pal = state.probe.defaultPalette;
  ok(`${app}: flow token is the brand flow`, /ff7a1a|ef6a12/i.test(pal.flow) && /2fd465|12a83f/i.test(pal.flow), pal.flow);
  ok(`${app}: secondary accent is leaf green`, /2fd465|12a83f/i.test(pal.accent2), pal.accent2);
  ok(`${app}: token scales present (radius + elevation)`, !!state.rmd && !!state.elev, `${state.rmd} / ${state.elev.slice(0, 18)}`);
  ok(`${app}: shared icon sprite complete`, state.icons === 6, `${state.icons}/6`);
  accents[app] = pal.accent;
  probes[app] = state.probe;
  ok(`${app}: accent is the brand orange`, /ff6a3d|e0502a/i.test(pal.accent), pal.accent);
  if (app === 'storefront') {
    ok('storefront: ribbon chips with visible art', state.mq > 0 && state.mqIco !== 'none', `${state.mq} chips, icon ${state.mqIco}`);
    ok('storefront: aurora blobs animate', !!state.aur && state.aur !== 'none', state.aur);
  }
  ok(`${app}: nothing left hidden after reveal`, state.hidden === 0, `${state.hidden} hidden`);
  ok(`${app}: LHM.hide + LHM.num exposed`, state.hide === 'function' && state.num === 'function', `${state.hide}/${state.num}`);
  await page.close();
}

ok('uniformity: palette + scale tokens identical', probes.storefront.tokens === probes.admin.tokens, `${probes.storefront.tokens} vs ${probes.admin.tokens}`);
ok('uniformity: .btn identical', probes.storefront.btn === probes.admin.btn, `${probes.storefront.btn} vs ${probes.admin.btn}`);
ok('uniformity: .card identical', probes.storefront.card === probes.admin.card, `${probes.storefront.card} vs ${probes.admin.card}`);
ok('uniformity: .search identical', probes.storefront.search === probes.admin.search, `${probes.storefront.search} vs ${probes.admin.search}`);
ok('uniformity: .icon-btn identical', probes.storefront.iconBtn === probes.admin.iconBtn, `${probes.storefront.iconBtn} vs ${probes.admin.iconBtn}`);
ok('uniformity: .toast + .tag + .drawer identical', [probes.storefront.toast, probes.storefront.tag, probes.storefront.drawer].join('|') === [probes.admin.toast, probes.admin.tag, probes.admin.drawer].join('|'), [probes.storefront.toast, probes.storefront.tag, probes.storefront.drawer].join('|') + ' vs ' + [probes.admin.toast, probes.admin.tag, probes.admin.drawer].join('|'));

// Add-to-cart: exactly one flying glyph (the duplicate fly in the old layers is gone),
// and the landing callback must complete without throwing.
{
  const { page } = await open('storefront');
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const added = await page.evaluate(() => {
    const btn = document.querySelector('.add, [data-act="inc"]');
    if (!btn) return 'no-add-button';
    window.__flyCount = 0;
    new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.classList && n.classList.contains('og-fly')) window.__flyCount++; }))).observe(document.body, { childList: true });
    btn.click();
    return 'clicked';
  });
  await page.waitForTimeout(1500); // past the flight, so the landing sequence runs
  const state = await page.evaluate(() => ({ flies: window.__flyCount || 0, cart: (document.querySelector('#cartCount') || {}).textContent }));
  if (added === 'clicked') {
    ok('storefront: one fly per add', state.flies === 1, `${state.flies} flies`);
    ok('storefront: fly lands without error', errs.length === 0, errs.join(' | '));
    ok('storefront: cart count increments', String(state.cart) === '1', `count ${state.cart}`);
  } else {
    ok('storefront: one fly per add', true, 'skipped (menu not rendered offline)');
  }
  await page.close();
}

// Composition (P2/P4): the skeleton is replaced, the cube is the hero object, cards are media-first.
{
  const { page } = await open('storefront');
  const s = await page.evaluate(() => {
    const em = document.querySelector('.card .emoji');
    const r = em ? em.getBoundingClientRect() : { width: 0, height: 1 };
    return {
      skel: document.querySelectorAll('.skeleton-grid').length,
      hero: !!document.querySelector('.hero-grid .float-layer .ogbox3d'),
      media: r.width / (r.height || 1),
      emPad: (() => { const em = document.querySelector('h1 em'); return em ? parseFloat(getComputedStyle(em).paddingRight) || 0 : 0; })(),
      best: document.querySelectorAll('.card.is-best').length
    };
  });
  ok('storefront: skeleton replaced by real cards', s.skel === 0, String(s.skel));
  ok('storefront: cube is the hero object', s.hero === true, String(s.hero));
  ok('storefront: dish card is media-first', s.media > 1.4, s.media.toFixed(2));
  ok('storefront: accent headline bleeds for its italic overhang', s.emPad > 0, String(s.emPad));
  await page.close();
}

// v2.1 surfaces: the category ink (storefront), and the spark draw-in + tab-morph name (admin).
{
  const { page } = await open('storefront');
  const ink = await page.evaluate(() => {
    const chips = document.querySelector('#chips');
    return { inks: document.querySelectorAll('#chips .chip-ink').length, child: !!(chips && [...chips.children].some((c) => c.classList.contains('chip-ink'))) };
  });
  ok('storefront: one category ink inside #chips', ink.inks === 1 && ink.child, JSON.stringify(ink));
  await page.close();
}
{
  const { page } = await open('admin');
  const s = await page.evaluate(() => {
    const sparks = document.querySelectorAll('.spark');
    const stroked = sparks.length ? [...sparks[0].querySelectorAll('path')].filter((p) => p.getAttribute('stroke') !== null) : [];
    return {
      sparks: sparks.length,
      pathLength: stroked.length ? stroked.every((p) => p.getAttribute('pathLength') === '100') : true,
      vtName: getComputedStyle(document.querySelector('.main')).viewTransitionName
    };
  });
  ok('admin: sparkline draw-in contract (pathLength 100)', s.pathLength, `${s.sparks} sparks`);
  ok('admin: content pane named for tab morphs', s.vtName === 'og-main', s.vtName);
  await page.close();
}

// Reduced motion: content visible, no splash, no fly.
{
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce' });
  await page.goto(`${base}/storefront/index.html`, { waitUntil: 'load', timeout: 45000 });
  await page.waitForTimeout(1200);
  const r = await page.evaluate(() => ({
    splash: !!document.getElementById('ogsplash'),
    hidden: [...document.querySelectorAll('.reveal,.cat,.signature')].filter((el) => getComputedStyle(el).opacity === '0').length,
    lhmReduce: !!(window.LHM && window.LHM.reduce),
    hideSync: (() => { const d = document.createElement('div'); let hit = false; if (window.LHM) window.LHM.hide(d, () => { hit = true; }); return hit; })()
  }));
  ok('reduced motion: no splash', r.splash === false, String(r.splash));
  ok('reduced motion: content visible', r.hidden === 0, `${r.hidden} hidden`);
  ok('reduced motion: runtime agrees', r.lhmReduce === true, String(r.lhmReduce));
  ok('reduced motion: LHM.hide completes synchronously', r.hideSync === true, String(r.hideSync));
  await page.close();
}

await browser.close();
server.close();
let fail = 0;
for (const r of results) {
  if (!r.pass) fail++;
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.extra ? `  [${r.extra}]` : ''}`);
}
console.log(`\n${results.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

