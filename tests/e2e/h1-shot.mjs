#!/usr/bin/env node
'use strict';
/* Screenshots the hero headline from a local static server so the italic overhang can be
   inspected visually. Usage: node tests/e2e/h1-shot.mjs [outfile] */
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
const out = path.resolve(process.argv[2] || 'tests/reports/h1-check.png');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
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
const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: 2 });
await page.goto(`${base}/storefront/index.html`, { waitUntil: 'load', timeout: 45000 });
await page.waitForTimeout(3000);
const box = await page.locator('h1').boundingBox();
await page.locator('h1').screenshot({ path: out });
const info = await page.evaluate(() => {
  const em = document.querySelector('h1 em');
  const s = getComputedStyle(em);
  return { text: em.textContent, padRight: s.paddingRight, fontStyle: s.fontStyle, clip: s.webkitBackgroundClip || s.backgroundClip };
});
console.log(JSON.stringify({ out, box, info }, null, 2));
await browser.close();
server.close();
