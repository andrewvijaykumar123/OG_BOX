/* Tiny static server for the browser suites. Serves the repo root; strips upgrade-insecure-requests for WebKit (local only). */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

export async function serve(root, engine = 'chromium') {
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
    if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404).end('no'); return; }
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      const html = engine === 'webkit' && path.extname(file) === '.html';
      res.end(html ? String(buf).replace(/upgrade-insecure-requests;?\s*/g, '') : buf);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

export const AYINI = {
  url: process.env.AYINI_URL || 'http://localhost:8788',
  user: process.env.AYINI_USER || 'cornerstoneadmin',
  pw: process.env.AYINI_PASSWORD || 'dev-only-password'
};

export async function ayiniUp() { return fetch(AYINI.url).then((r) => r.ok, () => false); }

/* The console rate-limits sign-ins (20 per 15 min per IP), so sign in once and reuse the session for every later context. */
let cachedSession = null;
export async function ayiniLogin(page) {
  if (cachedSession) {
    await page.addInitScript((s) => sessionStorage.setItem('ayini.session', s), cachedSession);
    await page.goto(AYINI.url, { waitUntil: 'load', timeout: 45000 });
    await page.waitForSelector('.shell', { timeout: 15000 });
    return;
  }
  await page.goto(AYINI.url, { waitUntil: 'load', timeout: 45000 });
  await page.fill('#u', AYINI.user);
  await page.fill('#p', AYINI.pw);
  await page.click('button.pri');
  await page.waitForSelector('.shell', { timeout: 15000 });
  cachedSession = await page.evaluate(() => sessionStorage.getItem('ayini.session'));
}

/* Prints failures grouped, then a one-line total; exits 1 on any failure. */
export function report(title, passes, failures) {
  const seen = new Map();
  for (const f of failures) { const k = f.replace(/\[.*\]$/, ''); const g = seen.get(k) || { n: 0, ex: f }; g.n++; seen.set(k, g); }
  for (const [, g] of seen) console.log(`FAIL  x${g.n} ${g.ex}`);
  console.log(`${title}: ${passes} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
