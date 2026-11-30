import { spawnSync } from 'node:child_process';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registry, root, sizeOf } from './registry.mjs';

const [area, selection = 'all'] = process.argv.slice(2);
if (!area || !['all', 'pr', 'small', 'medium', 'large'].includes(selection)) {
  throw new Error('Usage: node scripts/test-sizes/run.mjs AREA [all|pr|small|medium|large]');
}
const files = Object.keys(registry).filter(path => path.startsWith(`${area}/`) && /(?:\.test\.[cm]?[jt]s|\/test\.ts)$/.test(path));
if (!files.length) throw new Error(`Unknown test area: ${area}`);
const sizes = selection === 'all' ? ['small', 'medium', 'large'] : selection === 'pr' ? ['small', 'medium'] : [selection];
const selected = files.filter(path => sizes.includes(sizeOf(new URL(path, root))));
if (process.env.GOTOQUILL_TEST_PROFILE === 'pr' && selected.some(path => sizeOf(new URL(path, root)) === 'large')) {
  throw new Error('Large tests cannot run on pull_request');
}
if (!selected.length) {
  console.log(`No ${selection} tests in ${area}`);
} else {
  const args = selected.some(path => /\.[cm]?ts$/.test(path)) ? ['--import', 'tsx'] : [];
  // Resolve tsx in the calling package. Limit contention on two-core CI runners.
  const result = spawnSync(process.execPath, [...args, '--test', '--test-concurrency=2',
    ...selected.map(path => relative(process.cwd(), fileURLToPath(new URL(path, root))))], {
    stdio: 'inherit', env: process.env, timeout: 900_000,
  });
  if (result.error) console.error(result.error.message);
  process.exitCode = result.status ?? 1;
}
