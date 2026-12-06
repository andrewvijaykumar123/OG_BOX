#!/usr/bin/env node
'use strict';
/* Admin console E2E (no credentials needed): loads the live lock screen, checks the
   refactored wipe/theme path and the motion runtime, and fails on any page error.
   Usage: node tests/e2e/admin-load.mjs [url] */
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
function mod(name) {
  try { return require(name); } catch { /* fall through */ }
  return require(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', name));
}
const { chromium } = mod('playwright-core');
const url = process.argv[2] || 'https://ogbox-admin.pages.dev/';

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errs = [];
page.on('pageerror', (e) => errs.push({ kind: 'pageerror', msg: e.message }));
page.on('console', (m) => { if (m.type() === 'error' && !/firebase|firestore|Failed to fetch|ERR_|network/i.test(m.text())) errs.push({ kind: 'console', msg: m.text() }); });

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
await page.waitForTimeout(2500);

const state = await page.evaluate(() => {
  const lock = document.querySelector('#lock');
  return {
    title: document.title,
    lockVisible: !!lock && !lock.hidden,
    hasEmail: !!document.querySelector('#email'),
    hasPw: !!document.querySelector('#pw'),
    theme: document.documentElement.dataset.theme,
    bars: document.querySelectorAll('#ogprogress').length,
    lhm: window.LHM && window.LHM.v,
    brand: getComputedStyle(document.documentElement).getPropertyValue('--og-flow').trim(),
    legacyRefs: [...document.scripts].filter((s) => /cinematic|motion-extra/.test(s.src)).length
  };
});
console.log('console:', JSON.stringify(state, null, 2));

// Theme toggle must run through LHM.wipe and still flip the attribute.
// (JS click: on the lock screen the button sits behind the overlay for Playwright's hit-testing.)
const before = state.theme;
let after = before;
let formOk = false;
const errs2 = [];
try {
  await page.evaluate(() => { const b = document.querySelector('#themeBtn'); if (b) b.click(); });
  await page.waitForTimeout(900);
  after = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.evaluate(() => {
    const e = document.querySelector('#email'); if (e) { e.value = 'not-an-admin@example.invalid'; e.dispatchEvent(new Event('input', { bubbles: true })); }
    const p = document.querySelector('#pw'); if (p) { p.value = 'wrong-password-123'; p.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  formOk = await page.evaluate(() => document.querySelector('#email').value === 'not-an-admin@example.invalid');
} catch (e) { errs2.push(String(e.message).split('\n')[0]); }
console.log(`theme: ${before} -> ${after}`);

await browser.close();
const ok = state.lockVisible && state.hasEmail && state.hasPw && state.lhm === 2 && state.bars === 1 && state.legacyRefs === 0 && before !== after && formOk && errs.length === 0 && errs2.length === 0;
console.log(JSON.stringify({ lockVisible: state.lockVisible, hasEmail: state.hasEmail, hasPw: state.hasPw, lhm: state.lhm, bars: state.bars, legacyRefs: state.legacyRefs, themeFlipped: before !== after, formOk, errors: errs }, null, 2));
console.log(ok ? '\nPASS admin console end-to-end (lock, theme wipe, runtime, no errors)' : '\nFAIL admin console end-to-end');
process.exit(ok ? 0 : 1);
