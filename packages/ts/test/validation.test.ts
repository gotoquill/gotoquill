import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { decodePng } from '../src/validation.js';

const png = (color: number[]) => PNG.sync.write({width: 1, height: 1, data: Buffer.from(color)});
test('portable PNG decoder rejects empty ink, corrupt CRC and oversized dimensions before inflation', async () => {
  for (const color of [[255,255,255,255], [0,0,0,0], [254,254,254,1]])
    await assert.rejects(decodePng(png(color).toString('base64')), /visible ink/);
  const ink = png([0,0,0,255]);
  assert.deepEqual(await decodePng(ink.toString('base64')), ink);
  const broken = Buffer.from(ink); broken[29] ^= 1;
  await assert.rejects(decodePng(broken.toString('base64')), /visible ink/);
  const huge = Buffer.from(ink); huge.writeUInt32BE(16000001, 16);
  await assert.rejects(decodePng(huge.toString('base64')), /visible ink/);
  await assert.rejects(decodePng(ink.subarray(0, 20).toString('base64')), /visible ink/);
});
