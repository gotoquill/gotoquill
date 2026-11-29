import { build } from 'esbuild';
import { readFileSync, writeFileSync, readdirSync, statSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateNotices } from './bundle-notices.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(import.meta.url);
const assets = {};
function collect(dir) {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) collect(path);
    else assets[relative(join(root, 'assets'), path).replaceAll('\\', '/')] = readFileSync(path, 'utf8');
  }
}
collect(join(root, 'assets'));
const wasm = Object.fromEntries([
  '@embedpdf/pdfium/pdfium.wasm',
  '@jsquash/webp/codec/enc/webp_enc.wasm',
  '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm',
].map(name => [name, readFileSync(require.resolve(name)).toString('base64')]));
const result = await build({
  absWorkingDir: root, entryPoints: ['src/cli.ts'], outfile: 'dist/gotoquill.bundle.mjs',
  bundle: true, platform: 'node', format: 'esm', target: 'node20', metafile: true,
  write: false, legalComments: 'inline',
  banner: { js: `import {createRequire as bundleRequire} from 'node:module';\nimport {fileURLToPath as bundlePath} from 'node:url';\nimport {dirname as bundleDir} from 'node:path';\nconst require = bundleRequire(import.meta.url);\nconst __filename = bundlePath(import.meta.url), __dirname = bundleDir(__filename);\nconst __GOTOQUILL_ASSETS__ = ${JSON.stringify(assets)};\nconst __GOTOQUILL_WASM__ = ${JSON.stringify(wasm)};` },
  plugins: [{ name: 'no-shebang', setup(build) {
    build.onLoad({ filter: /[/\\]cli\.ts$/ }, args => ({ contents: readFileSync(args.path, 'utf8').replace(/^#![^\n]*\n/, ''), loader: 'ts' }));
  }}],
});
for (const [name, output] of Object.entries(result.metafile.outputs)) {
  for (const entry of output.imports) {
    if (!entry.path.startsWith('node:') && !require('node:module').builtinModules.includes(entry.path))
      throw new Error('Unbundled runtime import: ' + entry.path);
  }
}
for (const name of Object.keys(result.metafile.inputs)) {
  if (/(?:^|\/)cloud\//.test(name) || /(?:^|\/)sharp\//.test(name) || name.endsWith('.node'))
    throw new Error('Forbidden bundle input: ' + name);
}
const notices = generateNotices(result.metafile, root);
const output = result.outputFiles[0].text + '\n/* Bundled third-party notices\n' + notices.replaceAll('*/', '* /') + '\n*/\n';
writeFileSync(join(root, 'dist/gotoquill.bundle.mjs'), output);
writeFileSync(join(root, 'dist/bundle-meta.json'), JSON.stringify(result.metafile, null, 2) + '\n');
console.log(`Bundle: ${Buffer.byteLength(output)} bytes; embedded ${Object.keys(assets).length} assets and ${Object.keys(wasm).length} WASM modules.`);

// The npm launcher has a shebang; the shared Python payload stays shebang-free.
const launcher = join(root, 'dist/gotoquill.mjs');
writeFileSync(launcher, "#!/usr/bin/env node\nimport './gotoquill.bundle.mjs';\n");
chmodSync(launcher, 0o755);
