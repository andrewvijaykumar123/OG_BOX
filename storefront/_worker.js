/* Cloudflare Pages advanced mode: same-origin proxy so the console reaches the relay Worker through its own
   pages.dev address. Some networks block *.workers.dev, which made every email and push request fail with a
   "network or CORS error". Everything outside /relay/ is served as static files. */
const RELAY = 'https://ogbox.andrewvijaykumar123.workers.dev';

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname !== '/relay' && !url.pathname.startsWith('/relay/')) return env.ASSETS.fetch(req);
    const path = (url.pathname.slice('/relay'.length) || '/') + url.search;
    // A service binding named RELAY is preferred when the Pages project has one; otherwise the public address is used.
    const target = env.RELAY ? env.RELAY.fetch(new Request(`https://relay${path}`, req)) : fetch(new Request(`${RELAY}${path}`, req));
    return target;
  }
};
