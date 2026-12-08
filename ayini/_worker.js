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
    headers.set('cf-connecting-ip', request.headers.get('cf-connecting-ip') ?? '');
    return fetch(new Request(target, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body }));
  },
};
