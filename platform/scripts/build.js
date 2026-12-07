import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/**
 * Bundle the Worker the same way Cloudflare does (ESM, no Node built-ins) and fail if anything Node-specific leaks in.
 * `node:sqlite` (tests/dev) must never reach the production bundle.
 */
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'dist'), { recursive: true });
const result = await build({
  entryPoints: [join(root, 'src/worker/index.js')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  outfile: join(root, 'dist/worker.js'),
  logLevel: 'silent',
  metafile: true,
  minify: false,
});
const inputs = Object.keys(result.metafile.inputs);
const bad = inputs.filter((i) => /db-node|node:sqlite/.test(i));
const text = readFileSync(join(root, 'dist/worker.js'), 'utf8');
if (bad.length || /require\(['"]node:|from ['"]node:/.test(text)) {
  console.error('Worker bundle contains Node-only modules:', bad);
  process.exit(1);
}
writeFileSync(
  join(root, 'dist/BUILD.json'),
  JSON.stringify({ modules: inputs.length, bytes: statSync(join(root, 'dist/worker.js')).size }, null, 2),
);
console.log(
  `worker bundle ok: ${inputs.length} modules, ${(statSync(join(root, 'dist/worker.js')).size / 1024).toFixed(0)} KiB`,
);
