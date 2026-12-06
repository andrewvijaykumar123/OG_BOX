#!/usr/bin/env node
'use strict';
/* Add-an-item E2E: drives the real storefront (live or local) and captures every
   uncaught error, rejection and toast, so "Something went wrong" can be traced to a stack.
   Usage: node tests/e2e/add-item.mjs [url] */
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
function mod(name) {
  try { return require(name); } catch { /* fall through */ }
  return require(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', name));
}
const { chromium } = mod('playwright-core');

const url = process.argv[2] || 'https://ogbox.pages.dev/';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await ctx.newPage();

const errors = [];
const toasts = [];
page.on('pageerror', (e) => errors.push({ kind: 'pageerror', msg: e.message, stack: (e.stack || '').split('\n').slice(0, 6).join('\n') }));
page.on('console', (m) => { if (m.type() === 'error') errors.push({ kind: 'console', msg: m.text() }); });
await page.addInitScript(() => {
  window.__errs = [];
  addEventListener('error', (e) => window.__errs.push({ kind: 'error', msg: e.message, src: (e.filename || '') + ':' + (e.lineno || 0), stack: (e.error && e.error.stack) || '' }));
  addEventListener('unhandledrejection', (e) => window.__errs.push({ kind: 'rejection', msg: String((e.reason && (e.reason.code || e.reason.message)) || e.reason), stack: (e.reason && e.reason.stack) || '' }));
});

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(3500);

const before = await page.evaluate(() => ({
  count: (document.querySelector('#cartCount') || {}).textContent || '0',
  addButtons: document.querySelectorAll('.add, [data-act="inc"]').length,
  cards: document.querySelectorAll('.card').length,
  toasts: document.querySelectorAll('#toasts .toast').length
}));
console.log('before:', JSON.stringify(before));

// Click add the way a customer does, three times, waiting for each render.
for (let i = 1; i <= 3; i++) {
  const clicked = await page.evaluate(() => {
    const btn = document.querySelector('.card .add, .card [data-act="inc"]');
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!clicked) { console.log('NO ADD BUTTON FOUND'); break; }
  await page.waitForTimeout(900);
  const s = await page.evaluate(() => ({
    count: (document.querySelector('#cartCount') || {}).textContent || '0',
    toasts: [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim()),
    flies: document.querySelectorAll('.og-fly').length
  }));
  console.log(`add #${i}:`, JSON.stringify(s));
}

const after = await page.evaluate(() => ({
  count: (document.querySelector('#cartCount') || {}).textContent || '0',
  toasts: [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent.trim()),
  errs: window.__errs || []
}));
console.log('after:', JSON.stringify(after, null, 2));
if (errors.length) console.log('page errors:\n' + JSON.stringify(errors, null, 2));

// Open the cart sheet to make sure the drawer and quantity controls survive.
const cartOpened = await page.evaluate(() => {
  const b = document.querySelector('#cartBtn');
  if (b) b.click();
  return !!b;
});
await page.waitForTimeout(900);
const drawer = await page.evaluate((opened) => {
  const d = document.querySelector('#cartDrawer');
  return { opened, visible: !!d && !d.hidden, text: d ? d.innerText.slice(0, 160).replace(/\s+/g, ' ') : '' };
}, cartOpened);
console.log('cart:', JSON.stringify(drawer));

await browser.close();
const bad = (after.errs || []).length + errors.length;
console.log(bad ? `\nERRORS: ${bad}` : '\nNo uncaught errors.');
process.exit(bad ? 1 : 0);
