import { hmacHex, safeEqual } from './util.js';

const FIELDS = ['tenantId', 'actorId', 'ip', 'requestId', 'path', 'status', 'code', 'reason', 'deviceId'];

/**
 * Structured security event: one JSON line with `type: 'security'`. Only allow-listed scalar fields are emitted, so
 * tokens, codes, passwords and request bodies can never leak into logs.
 * @param {((line: Record<string, unknown>) => void) | undefined} sink
 * @param {string} event
 * @param {Record<string, unknown>} [fields]
 */
export function securityEvent(sink, event, fields = {}) {
  if (!sink) return;
  const line = { type: 'security', event, ts: new Date().toISOString() };
  for (const k of FIELDS) if (fields[k] !== undefined && fields[k] !== null) line[k] = String(fields[k]).slice(0, 120);
  sink(line);
}

/**
 * Client IP for rate limits and audit. `cf-connecting-ip` is used unless a `trustedSecret` is configured, in which case
 * the Ayini Pages proxy's `x-og-client-ip` is honoured only with a valid `x-og-client-ip-sig` (HMAC-SHA256 hex of the ip).
 * @param {Request} req @param {string} [trustedSecret]
 */
export async function clientIp(req, trustedSecret) {
  const direct = req.headers.get('cf-connecting-ip') ?? 'unknown';
  if (!trustedSecret) return direct;
  const ip = req.headers.get('x-og-client-ip') ?? '';
  const sig = (req.headers.get('x-og-client-ip-sig') ?? '').toLowerCase();
  if (!ip || ip.length > 64 || !sig) return direct;
  return safeEqual(await hmacHex(trustedSecret, ip), sig) ? ip : direct;
}
