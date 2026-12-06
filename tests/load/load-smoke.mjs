#!/usr/bin/env node
'use strict';
/* Dependency-free load smoke test: keeps `connections` sockets busy for `seconds`, then reports
   latency percentiles, throughput and the status histogram. Safe by design: low default load and
   it never posts to an endpoint that could trigger email/push unless you pass the body yourself.

   node tests/load/load-smoke.mjs --url https://ogbox.pages.dev/ --connections 20 --seconds 8
   node tests/load/load-smoke.mjs --url https://ogbox.andrewvijaykumar123.workers.dev/send --method POST --body {} --connections 10 --seconds 5
*/
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const val = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };
const url = new URL(val('url', 'https://ogbox.pages.dev/'));
const connections = Math.max(1, Math.min(100, Number(val('connections', 20))));
const seconds = Math.max(1, Math.min(120, Number(val('seconds', 8))));
const method = String(val('method', 'GET')).toUpperCase();
const body = val('body', null);
const maxErrPct = Number(val('max-error-rate', 2));
const maxP95 = Number(val('max-p95', 1500));
const outFile = val('out', null);
const headers = {};
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--header') {
    const raw = argv[i + 1] || '';
    const k = raw.indexOf(':');
    if (k > 0) headers[raw.slice(0, k).trim()] = raw.slice(k + 1).trim();
  }
}
if (body !== null) headers['Content-Length'] = Buffer.byteLength(body);

const lib = url.protocol === 'https:' ? https : http;
const agent = new lib.Agent({ keepAlive: true, maxSockets: connections });
const latency = [];
const statuses = {};
const errors = [];
let sent = 0;
let bytes = 0;
const deadline = Date.now() + seconds * 1000;

function once() {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = lib.request({ method, protocol: url.protocol, hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: url.pathname + url.search, headers, agent }, (res) => {
      res.on('data', (c) => { bytes += c.length; });
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        latency.push(ms);
        statuses[res.statusCode] = (statuses[res.statusCode] || 0) + 1;
        sent++;
        resolve();
      });
    });
    req.on('error', (e) => {
      errors.push(String(e.code || e.message));
      resolve();
    });
    if (body !== null) req.write(body);
    req.end();
  });
}

async function worker() {
  while (Date.now() < deadline) await once();
}

const pct = (p) => {
  if (!latency.length) return 0;
  const a = [...latency].sort((x, y) => x - y);
  return Math.round(a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] * 10) / 10;
};
const started = Date.now();
await Promise.all(Array.from({ length: connections }, worker));
agent.destroy();
const elapsed = (Date.now() - started) / 1000;
const total = Object.values(statuses).reduce((a, b) => a + b, 0);
const errPct = total ? Math.round(((errors.length + Object.entries(statuses).filter(([c]) => Number(c) >= 500).reduce((a, [, n]) => a + n, 0)) / total) * 10000) / 100 : 100;
const result = {
  target: url.href, method, connections, seconds: Math.round(elapsed * 10) / 10,
  requests: total, rps: Math.round((total / Math.max(elapsed, 0.001)) * 10) / 10,
  latencyMs: { p50: pct(50), p90: pct(90), p95: pct(95), p99: pct(99), max: latency.length ? Math.round(Math.max(...latency)) : 0 },
  statuses, errors: errors.slice(0, 5), errorRatePct: errPct,
  kbTransferred: Math.round(bytes / 1024), pass: { errorRate: errPct <= maxErrPct, p95: pct(95) <= maxP95 }
};
console.log(JSON.stringify(result, null, 2));
if (outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
}
process.exit(result.pass.errorRate && result.pass.p95 ? 0 : 1);
