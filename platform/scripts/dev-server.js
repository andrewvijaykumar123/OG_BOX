import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeDb } from '../src/kernel/db-node.js';
import { migrate } from '../src/kernel/migrate.js';
import { MIGRATIONS } from '../src/migrations/index.js';
import { createPlatform } from '../src/platform.js';
import { createConsoleApi } from '../src/console/api.js';
import { hashPassword } from '../src/console/auth.js';
import { seedDemo } from '../src/console/demo.js';

/**
 * Local Ayini: in-memory platform with the demo portfolio, the console API and the static site on one origin.
 *   AYINI_PASSWORD=... node scripts/dev-server.js [port]
 * Never used in production (the Worker serves the API; Pages serves the site).
 */
const port = Number(process.argv[2] ?? process.env.PORT ?? 8788);
const user = process.env.AYINI_USER ?? 'cornerstoneadmin';
const password = process.env.AYINI_PASSWORD ?? 'dev-only-password';
const root = resolve(fileURLToPath(new URL('../../ayini', import.meta.url)));
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};

const db = new NodeDb();
await migrate(db, MIGRATIONS);
const admin = { u: user, ...(await hashPassword(password)) };
const p = createPlatform({
  db,
  qrSecret: 'dev',
  publicBase: `http://localhost:${port}`,
  piiKey: btoa(String.fromCharCode(...new Uint8Array(32))),
  piiHashKey: 'dev',
  sessionSecret: 'dev',
  consoleAdmin: admin,
  consoleOwnerMfa: false, // local dev server only; the Worker always enforces owner MFA
});
console.log('seeding demo data…', await seedDemo(p));
const api = createConsoleApi(p, { allowedOrigins: [`http://localhost:${port}`] });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname.startsWith('/v1/console/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const r = await api(
        new Request(url, {
          method: req.method,
          headers: req.headers,
          body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
        }),
      );
      res.writeHead(r.status, Object.fromEntries(r.headers));
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    let file = normalize(join(root, decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname)));
    if (!file.startsWith(root + sep) && file !== root) throw new Error('outside root');
    const body = await readFile(file).catch(() => null);
    if (!body) file = join(root, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(body ?? (await readFile(file)));
  } catch {
    res.writeHead(404).end('not found');
  }
}).listen(port, () => console.log(`Ayini dev server http://localhost:${port}  (user ${user})`));
