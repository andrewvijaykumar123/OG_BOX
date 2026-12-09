#!/usr/bin/env node
/* Debug helper: finds which element causes horizontal overflow by hiding each one in turn.
   Usage: node tests/behaviour/find-overflow.mjs <storefront|admin> <viewport-name> [text-zoom-percent] [engine] */
import path from 'node:path';
import { launch, contextOptions, VIEWPORTS } from '../devices.mjs';
import { serve } from '../static.mjs';

const [app = 'storefront', vpName = 'phone', zoom = '100', engine = 'chromium'] = process.argv.slice(2);
const srv = await serve(path.resolve('.'), engine);
const b = await launch(engine);
const p = await (await b.newContext(contextOptions(VIEWPORTS.find((v) => v.name === vpName), engine))).newPage();
await p.goto(`${srv.base}/${app}/index.html`);
await p.waitForTimeout(2200);
if (zoom !== '100') await p.addStyleTag({ content: `html{font-size:${zoom}% !important}` });
await p.waitForTimeout(400);
console.log(await p.evaluate(() => {
  const base = document.documentElement.scrollWidth;
  const out = [`scrollWidth=${base} clientWidth=${document.documentElement.clientWidth}`];
  for (const el of [...document.body.querySelectorAll('*')].filter((e) => !e.closest('svg'))) {
    const d = el.style.display;
    el.style.display = 'none';
    const sw = document.documentElement.scrollWidth;
    el.style.display = d;
    if (sw < base) out.push(`${el.tagName}#${el.id}.${String(el.className).slice(0, 25)} -> ${sw}`);
  }
  return out.slice(0, 14).join('\n');
}));
await b.close();
srv.close();
