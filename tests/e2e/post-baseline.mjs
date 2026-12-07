#!/usr/bin/env node
'use strict';
/* Post-baseline intensive frontend stress suite:
   - Motion v2.1 race conditions (M.hide re-open, M.num, .chip-ink, #ogflash cleanup, View-Transition tab morphs)
   - Authenticated Admin layout matrix (9 tabs x 3 viewports x 2 themes: overflow, occlusion, errors)
   - Perks boundary & off-switch checks + Place-Order double-click idempotency
   Reuses admin/e2e/world.js (fake Firestore + local HTTP + msedge). */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { createWorld } = require(path.join(__dirname, '..', '..', 'admin', 'e2e', 'world.js'));

let passed = 0, failed = 0;
const failures = [];

function check(ok, label, detail) {
  if (ok) {
    passed++;
    console.log('PASS  ' + label + (detail !== undefined ? `  [${detail}]` : ''));
  } else {
    failed++;
    const msg = label + (detail !== undefined ? `  [${detail}]` : '');
    failures.push(msg);
    console.log('FAIL  ' + msg);
  }
}

async function run() {
  const root = path.join(__dirname, '..', '..');
  const w = await createWorld({
    shopDir: path.join(root, 'storefront'),
    adminDir: path.join(root, 'admin'),
    port: 8132,
  });
  try {
    // 1. Storefront Motion v2.1 + Idempotency + Perks OFF
    w.db.docs.set('config/perks', { park: false, kids: false });
    const shopH = await w.open('shop', { viewport: { width: 1360, height: 900 } });
    const shop = shopH.page;
    await shop.waitForSelector('.card', { timeout: 15000 });
    await shop.waitForTimeout(500);

    // 1a. M.hide mid-exit re-open race condition on #modal
    const modalRace = await shop.evaluate(async () => {
      const m = document.getElementById('modal');
      const card = m?.querySelector('.modal-card');
      if (!m || !card || !window.LHM?.hide) return { ok: false, reason: 'missing modal or LHM.hide' };
      m.hidden = false;
      window.LHM.hide(card, () => { m.hidden = true; }, { ms: 260 });
      await new Promise((r) => setTimeout(r, 50));
      delete card.dataset.ogHiding;
      card.getAnimations().forEach((a) => a.cancel());
      m.hidden = false;
      await new Promise((r) => setTimeout(r, 320));
      const ok = !m.hidden && !card.dataset.ogHiding;
      m.hidden = true;
      return { ok, hidden: m.hidden, hiding: card.dataset.ogHiding };
    });
    check(modalRace.ok, 'M.hide mid-exit re-open stays visible', JSON.stringify(modalRace));

    // 1b. M.num numeric tween + non-numeric fallback
    const numRes = await shop.evaluate(async () => {
      const el = document.createElement('b');
      el.textContent = '₹0';
      document.body.appendChild(el);
      window.LHM.num(el, '₹1,23,456', { ms: 120 });
      await new Promise((r) => setTimeout(r, 250));
      const lit = el.textContent;
      window.LHM.num(el, '—', { ms: 120 });
      const nonNum = el.textContent;
      el.remove();
      return { lit, nonNum };
    });
    check(numRes.lit === '₹1,23,456' && numRes.nonNum === '—', 'M.num tweens exact literal & falls back cleanly', JSON.stringify(numRes));

    // 1c. .chip-ink glides on click & hides when filtered out
    const chipRes = await shop.evaluate(async () => {
      const chips = [...document.querySelectorAll('#chips .chip')];
      const ink = document.querySelector('#chips .chip-ink');
      if (chips.length < 3 || !ink) return { ok: false, reason: 'missing chips/ink' };
      chips[1].click();
      await new Promise((r) => setTimeout(r, 120));
      const t1 = ink.style.transform || ink.style.left;
      chips[2].click();
      await new Promise((r) => setTimeout(r, 120));
      const t2 = ink.style.transform || ink.style.left;
      const wasOn = ink.classList.contains('on');
      const q = document.getElementById('search');
      q.value = 'zzzznonexistent999';
      q.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 120));
      const offWhenEmpty = !ink.classList.contains('on');
      q.value = '';
      q.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 120));
      return { ok: wasOn && t1 !== t2 && offWhenEmpty, t1, t2, wasOn, offWhenEmpty };
    });
    check(chipRes.ok, '.chip-ink glides between chips and fades when filtered away', JSON.stringify(chipRes));

    // 1d. celebrate #ogflash veil settles to opacity 0 & pointer-events none
    const flashClean = await shop.evaluate(async () => {
      window.LHM.sequence('celebrate', document.body);
      await new Promise((r) => setTimeout(r, 900));
      const v = document.getElementById('ogflash');
      if (!v) return true;
      const st = getComputedStyle(v);
      return st.opacity === '0' && st.pointerEvents === 'none';
    });
    check(flashClean, 'celebrate #ogflash veil settles to opacity 0 & pointer-events none');

    // 1e. Perks OFF -> #perksBtn is hidden
    const perksBtnHidden = await shop.evaluate(() => document.getElementById('perksBtn')?.hidden === true);
    check(perksBtnHidden, 'perks OFF hides #perksBtn');

    // 1f. Double-click Place Order idempotency
    const beforeOrders = [...w.db.docs.keys()].filter((k) => k.startsWith('orders/')).length;
    await shop.click('.card .add >> nth=0');
    await shop.click('#cartBtn');
    await shop.waitForSelector('#cartDrawer.open', { timeout: 5000 });
    await shop.click('#toCheckout');
    await shop.waitForSelector('#coName', { timeout: 5000 });
    await shop.fill('#coName', 'Double Click Test');
    await shop.fill('#coPhone', '9876543210');
    await shop.click('#placeOrder', { clickCount: 2, delay: 30 });
    await shop.waitForTimeout(600);
    const afterOrders = [...w.db.docs.keys()].filter((k) => k.startsWith('orders/')).length;
    check(afterOrders === beforeOrders + 1, 'double-clicking Place Order creates exactly 1 order', `${beforeOrders} -> ${afterOrders}`);
    await shopH.ctx.close();

    // 1g. Perks ON -> Kids count boundary (>6 rejected)
    w.db.docs.set('config/perks', { park: true, kids: true });
    const shopPerksH = await w.open('shop', { viewport: { width: 390, height: 844 } });
    const shopPerks = shopPerksH.page;
    await shopPerks.waitForSelector('.card', { timeout: 15000 });
    await shopPerks.click('#perksBtn');
    await shopPerks.waitForSelector('#perksDrawer.open', { timeout: 5000 });
    await shopPerks.click('[data-tkv="kids"]');
    await shopPerks.waitForTimeout(150);
    await shopPerks.fill('#kdName', 'Parent One');
    await shopPerks.fill('#kdPhone', '9876543210');
    await shopPerks.fill('#kdCount', '7');
    const beforeKids = [...w.db.docs.keys()].filter((k) => k.startsWith('kids/')).length;
    await shopPerks.click('#kdSend');
    await shopPerks.waitForTimeout(300);
    const kidsDocs = [...w.db.docs.entries()].filter(([k]) => k.startsWith('kids/')).map(([, v]) => v);
    const kids7Safe = kidsDocs.length === beforeKids || kidsDocs.every((d) => d.g >= 1 && d.g <= 6);
    check(kids7Safe, 'kids play-area never submits >6 children', JSON.stringify(kidsDocs.map((d) => d.g)));
    await shopPerksH.ctx.close();

    // 2. Authenticated Admin Console: Tab Morphs + Layout Matrix (9 tabs x 3 viewports x 2 themes)
    w.db.docs.set('config/events', { on: true });
    const adminH = await w.open('admin', { viewport: { width: 1440, height: 900 } });
    const loggedIn = await w.login(adminH);
    check(loggedIn, 'admin login succeeds for authenticated layout audit');
    const admin = adminH.page;
    await admin.waitForTimeout(400);

    const tabs = ['orders', 'deliveries', 'events', 'perks', 'analytics', 'menu', 'history', 'feedback', 'settings'];
    for (const t of tabs) {
      await admin.click(`#nav button[data-tab="${t}"]`);
      await admin.waitForTimeout(60);
    }
    await admin.waitForTimeout(400);
    check(w.errors.length === 0, 'rapid Admin View-Transition tab morphs produce 0 page errors', w.errors.join(' | '));

    const viewports = [
      { name: 'phone', width: 390, height: 844 },
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'desktop', width: 1440, height: 900 },
    ];
    for (const theme of ['dark', 'light']) {
      await admin.evaluate((th) => { document.documentElement.setAttribute('data-theme', th); }, theme);
      for (const vp of viewports) {
        await admin.setViewportSize({ width: vp.width, height: vp.height });
        await admin.waitForTimeout(150);
        for (const t of tabs) {
          await admin.click(`#nav button[data-tab="${t}"]`);
          await admin.waitForTimeout(180);
          const geom = await admin.evaluate(() => {
            const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
            const occluded = [];
            const els = document.querySelectorAll('.main button, .main a, .main input, .main select');
            for (const el of els) {
              const r = el.getBoundingClientRect();
              if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue;
              const st = getComputedStyle(el);
              if (st.visibility === 'hidden' || st.display === 'none' || st.pointerEvents === 'none') continue;
              const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
              const hit = document.elementFromPoint(cx, cy);
              if (hit && !el.contains(hit) && !hit.contains(el)) {
                occluded.push((el.id || el.className || el.tagName) + ' -> ' + (hit.id || hit.className || hit.tagName));
              }
            }
            return { overflow, occluded: occluded.slice(0, 5) };
          });
          check(geom.overflow <= 0, `admin ${vp.name} ${theme} [${t}]: no horizontal overflow`, `overflow=${geom.overflow}`);
          check(geom.occluded.length === 0, `admin ${vp.name} ${theme} [${t}]: no occluded controls`, geom.occluded.join('; '));
        }
      }
    }

    check(w.errors.length === 0, 'authenticated admin matrix has 0 page/console errors', w.errors.join(' | '));
    await adminH.ctx.close();
  } finally {
    await w.close();
  }
  console.log(`\nPOST-BASELINE SUMMARY: ${passed} passed, ${failed} failed`);
  if (failures.length) console.log('FAILURES:\n - ' + failures.join('\n - '));
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error(e); process.exit(2); });
