import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { hmacHex, sha256Hex } from '../src/kernel/util.js';

/**
 * Replay a provider webhook fixture against a running API with a valid signature (for provider-console and
 * integration testing):
 *   node scripts/replay-webhook.js fixtures/webhooks/razorpay-payment-captured.json --url https://api.example/v1/webhooks/payments/razorpay/T1 --secret <webhook secret>
 * Fixtures contain placeholders (`__PROVIDER_REF__`, `__AMOUNT__`) that you pass with --ref and --amount.
 */
const [file, ...rest] = process.argv.slice(2);
const arg = (n) => rest[rest.indexOf(`--${n}`) + 1];
if (!file || !arg('url') || !arg('secret')) {
  console.error(
    'usage: replay-webhook.js <fixture.json> --url <endpoint> --secret <secret> [--ref <providerRef>] [--amount <paise>]',
  );
  process.exit(2);
}
const fixture = JSON.parse(readFileSync(file, 'utf8'));
const body = JSON.stringify(fixture.body)
  .replaceAll('__PROVIDER_REF__', arg('ref') ?? 'order_demo')
  .replaceAll('"__AMOUNT__"', arg('amount') ?? '10000');
const headers = { 'content-type': 'application/json' };
const ts = String(Date.now());
if (fixture.scheme === 'razorpay') headers['x-razorpay-signature'] = await hmacHex(arg('secret'), body);
else if (fixture.scheme === 'sandbox') headers['x-og-signature'] = await hmacHex(arg('secret'), body);
else if (fixture.scheme === 'meta') headers['x-hub-signature-256'] = `sha256=${await hmacHex(arg('secret'), body)}`;
else if (fixture.scheme === 'phonepe') {
  const b64 = btoa(
    JSON.stringify(fixture.body.inner)
      .replaceAll('__PROVIDER_REF__', arg('ref') ?? 'order_demo')
      .replaceAll('"__AMOUNT__"', arg('amount') ?? '10000'),
  );
  headers['x-verify'] = `${await sha256Hex(b64 + arg('secret'))}###1`;
  fixture.rawOverride = JSON.stringify({ response: b64 });
} else if (fixture.scheme === 'cashfree') {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(arg('secret')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  headers['x-webhook-timestamp'] = ts;
  headers['x-webhook-signature'] = btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ts + body)))),
  );
} else throw new Error(`unknown scheme ${fixture.scheme} in ${basename(file)}`);
const res = await fetch(arg('url'), { method: 'POST', headers, body: fixture.rawOverride ?? body });
console.log(res.status, await res.text());
