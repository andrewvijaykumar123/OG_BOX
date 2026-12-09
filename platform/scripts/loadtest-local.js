import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { NodeDb } from '../src/kernel/db-node.js';
import { migrate } from '../src/kernel/migrate.js';
import { MIGRATIONS } from '../src/migrations/index.js';
import { createPlatform } from '../src/platform.js';
import { createApi } from '../src/api/router.js';
import { createConsoleApi } from '../src/console/api.js';
import { hashPassword } from '../src/console/auth.js';
import { seedDemo } from '../src/console/demo.js';
import { runMaintenance } from '../src/worker/maintenance.js';

/**
 * Local stand-in for the deployed Worker + static sites, used to check the load-test harness before it is pointed at
 * Cloudflare. Loads the SQL from loadtest-setup.js. In-memory, single process: its timings say nothing about production.
 *   node scripts/loadtest-local.js <loadtest.sql> [port]
 */
const sqlFile = process.argv[2];
const port = Number(process.argv[3] ?? 8790);
const db = new NodeDb();
await migrate(db, MIGRATIONS);
const p = createPlatform({
  db,
  qrSecret: 'lt',
  publicBase: `http://localhost:${port}`,
  piiKey: btoa(String.fromCharCode(...new Uint8Array(32))),
  piiHashKey: 'lt',
  sessionSecret: 'lt',
  consoleAdmin: { u: 'cornerstoneadmin', ...(await hashPassword('local-only-password')) },
  consoleOwnerMfa: false, // local load test only
});
await seedDemo(p);
for (const line of readFileSync(sqlFile, 'utf8').split('\n')) if (line.startsWith('INSERT')) await db.run(line);
const api = createApi(p, {});
const consoleApi = createConsoleApi(p, {});
setInterval(() => runMaintenance(p).catch((e) => console.error('maintenance', e.message)), 10_000).unref();

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (!url.pathname.startsWith('/v1/'))
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<html>ok</html>');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await (url.pathname.startsWith('/v1/console/') ? consoleApi : api)(
    new Request(url, {
      method: req.method,
      headers: req.headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks),
    }),
  );
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(port, () => console.log(`loadtest-local http://localhost:${port}`));
