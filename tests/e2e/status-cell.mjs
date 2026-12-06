#!/usr/bin/env node
'use strict';
/* Status-cell probe: renders the real history markup inside the console, in a deliberately narrow
   column, and asserts the status pills never paint over each other. Screenshot for eyeballing.
   Usage: node tests/e2e/status-cell.mjs */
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
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404).end('no'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
await page.goto(`${base}/admin/index.html`, { waitUntil: 'load', timeout: 45000 });
await page.waitForTimeout(1200);

/* Same markup renderHistory produces for the status cell, in a 200px column so it must wrap. */
await page.evaluate(() => {
  const host = document.createElement('div');
  host.id = 'probe';
  host.style.cssText = 'position:fixed;left:24px;top:24px;z-index:9999;width:240px;background:var(--bg);padding:12px';
  host.innerHTML = `<div class="table-wrap"><table class="tbl"><thead><tr><th>Status</th></tr></thead><tbody>
    <tr><td><div class="st-wrap"><span class="badge" style="background:#34d399">Delivered · verified</span><span class="chip ok">🔐 Code verified</span></div></td></tr>
    <tr><td><div class="st-wrap"><span class="badge" style="background:#fbbf24">Rejected</span><span class="chip warn">✋ Closed manually</span></div><div class="st-reason muted">Item out of stock</div></td></tr>
    <tr><td><div class="st-wrap"><span class="badge" style="background:#60a5fa">Out for delivery</span><span class="chip ok">🔐 Code</span><span class="chip">UPI paid</span></div></td></tr>
  </tbody></table></div>`;
  document.body.appendChild(host);
});
await page.waitForTimeout(300);

const res = await page.evaluate(() => {
  const hits = [];
  const cells = [...document.querySelectorAll('#probe .st-wrap')];
  for (const cell of cells) {
    const els = [...cell.querySelectorAll('.badge,.chip')];
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const a = els[i].getBoundingClientRect(), b = els[j].getBoundingClientRect();
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 2 && oy > 2) hits.push(`${els[i].textContent.trim()} over ${els[j].textContent.trim()} (${Math.round(ox)}×${Math.round(oy)})`);
      }
    }
  }
  const cellRects = cells.map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
  return { hits, cellRects, display: cells[0] ? getComputedStyle(cells[0]).display : 'none' };
});

await page.locator('#probe').screenshot({ path: path.join(ROOT, 'tests/reports/status-cell.png') });
await browser.close();
server.close();

console.log(JSON.stringify(res, null, 2));
const ok = res.hits.length === 0 && res.display === 'flex';
console.log(ok ? '\nPASS status pills wrap without overlapping' : '\nFAIL status pills overlap');
process.exit(ok ? 0 : 1);
