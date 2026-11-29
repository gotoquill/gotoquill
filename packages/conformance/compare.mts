/** Test-only raster comparison shared by engine and Node API suites. */
import { createRequire } from 'node:module';
const require = createRequire(new URL('../ts/package.json', import.meta.url));
const sharp = require('sharp');

export async function rasterDifference(actual: Uint8Array, expected: Uint8Array) {
  const decode = (bytes: Uint8Array) => sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const [a, b] = await Promise.all([decode(actual), decode(expected)]);
  if (a.info.width !== b.info.width || a.info.height !== b.info.height) return { mean: 1, ink: 1, changed: 1, dimensions: false };
  let total = 0, foreground = 0, changed = 0, inkError = 0;
  for (let i = 0; i < a.data.length; i += 3) {
    let delta = 0, ink = false;
    for (let channel = 0; channel < 3; channel++) {
      delta += Math.abs(a.data[i + channel] - b.data[i + channel]);
      ink ||= Math.min(a.data[i + channel], b.data[i + channel]) < 240;
    }
    total += delta;
    if (delta > 60) changed++;
    if (ink) { foreground++; inkError += delta; }
  }
  return { mean: total / a.data.length / 255,
    ink: inkError / Math.max(1, foreground) / 3 / 255,
    changed: changed / (a.data.length / 3), dimensions: true };
}

export function placementDifferences(actual: any[], expected: any[], tolerance = 1.5): string[] {
  const errors: string[] = [];
  if (actual.length !== expected.length) errors.push(`count ${actual.length} != ${expected.length}`);
  expected.forEach((p, i) => {
    const q = actual[i];
    if (!q) return;
    for (const key of ['kind', 'page', 'field_name']) if ((p[key] ?? (key === 'page' ? 1 : null)) !== (q[key] ?? (key === 'page' ? 1 : null))) errors.push(`${i}.${key}: ${q[key]} != ${p[key]}`);
    for (const key of ['x', 'y', 'width', 'height']) if (Math.abs(p[key] - q[key]) > tolerance) errors.push(`${i}.${key}: ${q[key]} != ${p[key]}`);
  });
  return errors;
}
