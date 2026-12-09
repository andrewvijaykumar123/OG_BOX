/* Shared device matrix + browser launcher for the layout, TV, behaviour and flow suites.
   Classes: phone | tablet | laptop | desktop | tv. Engines: chromium | webkit | firefox.
   Chromium runs every class; WebKit covers phone/tablet (iOS/iPadOS Safari); Firefox covers laptop/desktop. */
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function mod(name) {
  const roots = [path.resolve(import.meta.dirname, '..', 'admin', 'node_modules'), path.join(process.env.TEMP || '', 'lhrules', 'node_modules')];
  for (const r of roots) { try { return require(path.join(r, name)); } catch { /* next */ } }
  return require(name);
}
const pw = mod('playwright-core');

export const VIEWPORTS = [
  { name: 'fold-cover', cls: 'phone', w: 280, h: 653, dpr: 3 },
  { name: 'phone-xs', cls: 'phone', w: 320, h: 568, dpr: 2 },
  { name: 'phone-sm', cls: 'phone', w: 360, h: 740, dpr: 3 },
  { name: 'phone', cls: 'phone', w: 390, h: 844, dpr: 3 },
  { name: 'phone-lg', cls: 'phone', w: 430, h: 932, dpr: 3 },
  { name: 'phone-land', cls: 'phone', w: 844, h: 390, dpr: 3 },
  { name: 'tablet', cls: 'tablet', w: 768, h: 1024, dpr: 2 },
  { name: 'tablet-air', cls: 'tablet', w: 820, h: 1180, dpr: 2 },
  { name: 'ipad-pro', cls: 'tablet', w: 1024, h: 1366, dpr: 2 },
  { name: 'tablet-land', cls: 'tablet', w: 1180, h: 820, dpr: 2 },
  { name: 'laptop', cls: 'laptop', w: 1024, h: 768, dpr: 1 },
  { name: 'laptop-hd', cls: 'laptop', w: 1366, h: 768, dpr: 1 },
  { name: 'laptop-wide', cls: 'laptop', w: 1440, h: 900, dpr: 1 },
  { name: 'fullhd', cls: 'desktop', w: 1920, h: 1080, dpr: 1 },
  { name: 'qhd', cls: 'desktop', w: 2560, h: 1440, dpr: 1 },
  { name: 'ultrawide', cls: 'desktop', w: 2560, h: 1080, dpr: 1 },
  { name: 'tv-720p', cls: 'tv', w: 1280, h: 720, dpr: 1 },
  { name: 'tv-1080p', cls: 'tv', w: 1920, h: 1080, dpr: 1 },
  { name: 'tv-4k', cls: 'tv', w: 3840, h: 2160, dpr: 1 }
].map((v) => ({ ...v, touch: v.cls === 'phone' || v.cls === 'tablet', mobile: v.cls === 'phone' || v.cls === 'tablet' }));

/* Which engines run which class. */
export const ENGINES_FOR = {
  phone: ['chromium', 'webkit'],
  tablet: ['chromium', 'webkit'],
  laptop: ['chromium', 'firefox'],
  desktop: ['chromium', 'firefox'],
  tv: ['chromium']
};

/* Quick inner loop: one phone + one desktop, Chromium only. */
export const QUICK = ['phone', 'laptop-wide'];

export function parseArgs(argv = process.argv.slice(2)) {
  const get = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
  return { quick: argv.includes('--quick'), engine: get('engine'), cls: get('class'), apps: get('apps')?.split(',') };
}

/* Viewports for an engine (+ optional class filter, or the quick set). */
export function select({ quick, engine = 'chromium', cls } = {}) {
  let list = VIEWPORTS.filter((v) => (!cls || v.cls === cls) && ENGINES_FOR[v.cls].includes(engine));
  if (quick) list = VIEWPORTS.filter((v) => QUICK.includes(v.name));
  return list;
}

export async function launch(engine = 'chromium') {
  if (engine === 'chromium') {
    try { return await pw.chromium.launch({ channel: 'msedge', headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] }); } catch { /* fall back to bundled */ }
    return pw.chromium.launch({ headless: true, args: ['--disable-dev-shm-usage', '--disable-gpu'] });
  }
  return pw[engine].launch({ headless: true });
}

/* Context options for a viewport. Firefox does not support isMobile. */
export function contextOptions(vp, engine = 'chromium', extra = {}) {
  const o = { viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.dpr, hasTouch: vp.touch, ...extra };
  if (vp.mobile && engine !== 'firefox') o.isMobile = true;
  return o;
}
