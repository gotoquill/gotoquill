import { readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = new URL('../../', import.meta.url);
export const registry = JSON.parse(readFileSync(new URL('./registry.json', import.meta.url), 'utf8'));
export const limits = Object.freeze({ small: 2_000, medium: 60_000, large: 600_000 });

export function sizeOf(url) {
  const path = relative(fileURLToPath(root), fileURLToPath(url)).replaceAll('\\', '/');
  const size = registry[path];
  if (!Object.hasOwn(limits, size)) throw new Error(`Missing test size: ${path}`);
  // PR 80's quick profile stays medium; its full 12-page flow stays large.
  if (path === 'tests/e2e/mcp_apps_host/host.test.mjs') {
    const command = JSON.parse(process.env.GOTOQUILL_SERVER_CMD || '[]');
    const node = /(^|\/)node$/.test(command[0] || '');
    if (!node || process.env.GOTOQUILL_APPBRIDGE_FULL === '1') return 'large';
  }
  return size;
}
