#!/usr/bin/env node
/* Ayini control-plane UI flow: real clicks through guardrails, lifecycle, announcements, operators and approvals.

   AYINI_URL=http://localhost:8788 AYINI_PASSWORD=... node tests/ayini/flow.mjs
   Runs against the local dev server (scripts/dev-server.js), whose data is in memory. Needs playwright-core (see smoke.mjs).
*/
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.TEMP || '', 'lhrules', 'node_modules', 'playwright-core'));
const url = process.env.AYINI_URL ?? 'http://localhost:8788';
const password = process.env.AYINI_PASSWORD;
if (!password) { console.error('Set AYINI_PASSWORD'); process.exit(2); }

const browser = await chromium.launch({ channel: 'msedge', headless: true });
const [vw, vh] = (process.env.FLOW_VP || '1440x900').split('x').map(Number); // e.g. FLOW_VP=390x844; needs a fresh dev server per run (the flow changes state)
const touch = vw < 1100;
const page = await (await browser.newContext({ viewport: { width: vw, height: vh }, hasTouch: touch, isMobile: vw < 900 })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`page error ${e.stack ?? e}`));
// the single 400 is the deliberate maker-checker refusal below
let refused = 0;
page.on('console', (m) => m.type() === 'error' && (/status of 400/.test(m.text()) && ++refused === 1 ? 0 : errors.push(`console ${m.text()}`)));
const step = (name) => console.log(`- ${name}`);
const go = async (hash) => { await page.evaluate((h) => (location.hash = h), hash); await page.waitForTimeout(900); };
const confirm = async (label) => {
  await page.fill('#cp', password);
  await page.click(`.modal button:has-text("${label}")`);
  await page.waitForTimeout(700);
};
const toastText = () => page.locator('.toast').last().textContent();

await page.goto(url);
await page.fill('#u', 'cornerstoneadmin');
await page.fill('#p', password);
await page.click('button.pri');
await page.waitForSelector('.shell');

step('guardrail saved in observe mode');
await go('/brands/spice-route/control?tab=pol');
await page.selectOption('[data-mode="maxDiscountBps"]', 'observe');
await page.fill('[data-v="maxDiscountBps"]', '12');
await page.click('[data-save]');
await confirm('Save');
await page.waitForSelector('text=policy v1');

step('menu tab explains an empty menu without errors');
await go('/brands/spice-route/control?tab=menu');
await page.waitForSelector('text=Publish prices');

step('lifecycle: read-only, then active again');
await go('/brands/spice-route/control?tab=life');
await page.click('[data-state="restricted"]');
await page.fill('.modal input[name="reason"]', 'UI flow test');
await page.click('.modal button:has-text("Continue")');
await confirm('Make read-only');
await page.waitForSelector('.chip:has-text("restricted")');
await page.click('[data-state="active"]');
await page.fill('.modal input[name="reason"]', 'UI flow test done');
await page.click('.modal button:has-text("Continue")');
await confirm('Activate');
await page.waitForSelector('.chip:has-text("active")');

step('invalid transition is not offered from active (no erase button)');
if (await page.locator('[data-erase]').count()) throw new Error('erase must not be offered for an active brand');

step('announcement published');
await go('/comms');
await page.click('[data-ann]');
await page.fill('.modal input[name="title"]', 'Flow test notice');
await page.click('.modal button:has-text("Publish")');
await page.waitForSelector('text=Flow test notice');

step('playbook starts as a dry run');
await page.click('[data-pb]');
await page.fill('.modal input[name="name"]', 'Flow playbook');
await page.click('.modal button:has-text("Continue")');
await page.waitForSelector('.chip:has-text("dry run")');

step('operator added, then maker-checker refuses with one owner');
await go('/team');
await page.click('[data-new]');
await page.fill('.modal input[name="username"]', 'analyst.one');
await page.fill('.modal input[name="password"]', 'Analyst-Passw0rd!');
await page.click('.modal button:has-text("Add")');
await confirm('Confirm');
await page.waitForSelector('td:has-text("analyst.one")');
await page.click('[data-mc]');
await confirm('Confirm');
await page.waitForSelector('.toast.bad');
if (!/second owner/i.test(await toastText())) throw new Error(`unexpected message: ${await toastText()}`);

step('billing screen loads and generates (nothing to invoice for demo brands)');
await go('/billing');
await page.click('[data-gen]');
await page.click('.modal button:has-text("Continue")');
await confirm('Confirm');
await page.waitForSelector('text=0 invoices created');

await browser.close();
if (errors.length) { console.error([...new Set(errors)].join('\n')); process.exit(1); }
console.log('ayini flow ok');
