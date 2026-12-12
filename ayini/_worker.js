/**
 * Cloudflare Pages advanced-mode worker. Serves the static site and forwards /v1/console/* to the platform Worker so the
 * browser only ever talks to one origin (no CORS, no API URL in the front end).
 * Set the Pages variable API_ORIGIN, e.g. https://ogbox-platform.<account>.workers.dev
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/v1/console/')) return env.ASSETS.fetch(request);
    if (!env.API_ORIGIN)
      return Response.json({ error: { code: 'service_unavailable', message: 'API_ORIGIN is not configured' } }, { status: 503 });
    const target = new URL(url.pathname + url.search, env.API_ORIGIN);
    const headers = new Headers(request.headers);
    headers.set('origin', url.origin);
    const ip = request.headers.get('cf-connecting-ip') ?? '';
    headers.delete('x-og-client-ip');
    headers.delete('x-og-client-ip-sig');
    // Workers cannot spoof cf-connecting-ip on the next hop, so the real client IP travels as an HMAC-signed header the platform verifies (TRUSTED_IP_SECRET).
    if (env.TRUSTED_IP_SECRET && ip) {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.TRUSTED_IP_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip));
      headers.set('x-og-client-ip', ip);
      headers.set('x-og-client-ip-sig', [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join(''));
    }
    try {
      return await fetch(new Request(target, {
        method: request.method,
        headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      }));
    } catch (_) {
      return Response.json(
        { error: { code: 'upstream_unreachable', message: 'Platform API is temporarily unavailable' } },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      );
    }
  },
};
