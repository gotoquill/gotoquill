import type { it as nodeIt } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rasterDifference, placementDifferences } from './compare.mjs';
import { renderPagePng } from '../ts/src/render.js';

const directory = new URL('./golden/', import.meta.url);
export const golden = JSON.parse(readFileSync(new URL('python.json', directory), 'utf8'));
export const readGolden = (path: string) => readFileSync(new URL(path, directory));
export const readFixture = (path: string) => readFileSync(new URL('../' + path, directory));
export const signature = readGolden('fixtures/signature.png');

export async function assertRaster(actual: Uint8Array, expected: Uint8Array) {
  const difference = await rasterDifference(actual, expected);
  assert.ok(difference.dimensions && difference.mean <= 0.0001 && difference.ink <= 0.01 && difference.changed <= 0.0002,
    JSON.stringify(difference));
}

export function paritySuite(it: typeof nodeIt, api: {inspect: Function; detect: Function; stamp: Function}) {
  for (const c of golden.cases) {
    it(`Python parity: ${c.name} (inspect, ordered placements, method, every page raster)`, async () => {
      const data = readFixture(c.fixture);
      assert.deepEqual(await api.inspect(data), c.inspection);
      const result = await api.detect(data, {addDate: true});
      assert.deepEqual(placementDifferences(result.placements, c.placements), []);
      assert.equal(result.placement_info.method, c.placement_info.method);
      // Use actual detected coordinates, except explicitly requested initials.
      const placements = c.name === 'initials' ? c.stamp_placements : result.placements;
      const stamped = await api.stamp({pdfBytes:data, placements, signaturePng:signature, initialsPng:signature,
        signerName:golden.signer_name, signedAt:new Date(golden.signed_at), requestId:'synthetic-golden', signer:{date_format:'DD/MM/YYYY'}});
      for (let i = 0; i < c.original.length; i++) {
        await assertRaster(await renderPagePng(data, i + 1, golden.width_px), readGolden(c.original[i].file));
        await assertRaster(await renderPagePng(stamped, i + 1, golden.width_px), readGolden(c.stamped[i].file));
      }
    });
  }
  for (const c of golden.variants) {
    it(`Python stamping: ${c.name}`, async () => {
      const stamped = await api.stamp({pdfBytes:readGolden('fixtures/english-contract.pdf'), placements:c.placements,
        signaturePng:c.no_image ? null : readGolden('fixtures/' + c.image), initialsPng:c.no_image ? null : signature,
        signerName:golden.signer_name, signedAt:new Date(golden.signed_at), requestId:'synthetic-golden',
        signedByLine:c.options.signed_by_line, ...c.options});
      await assertRaster(await renderPagePng(stamped, 1, golden.width_px), readGolden(c.stamped[0].file));
    });
  }
}
