import { paritySuite, golden, readFixture, readGolden, signature, assertRaster } from '../../conformance/suite.mjs';
import { detectLocalPlacementsWithMeta, detectPlacementsWithMeta } from '../src/placement.js';
import { stampLocalPdf, stampPdf, inspectLocalPdf } from '../src/pdf.js';
import { renderPagePng } from '../../ts/src/render.js';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from 'node:assert/strict';

paritySuite(it, { inspect:inspectLocalPdf, detect:detectLocalPlacementsWithMeta, stamp:stampLocalPdf });

it('raster checks reject missing ink and changed placement order', async () => {
  const c = golden.cases.find((c: any) => c.name === 'english-contract');
  await assert.rejects(assertRaster(readGolden(c.original[0].file), readGolden(c.stamped[0].file)));
});

const defaults = JSON.parse(readGolden('engine-defaults.json').toString());
for (const c of golden.cases) {
  it(`stable default contract: ${c.name} (documented differences from Python)`, async () => {
    const data = readFixture(c.fixture);
    const result = await detectPlacementsWithMeta(data);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), defaults[c.name].detection);
    const stamped = await stampPdf(data,c.stamp_placements,signature,signature,{signerName:golden.signer_name,dateIso:'2026-11-29'});
    for (let i=0;i<c.stamped.length;i++) await assertRaster(await renderPagePng(stamped,i+1,golden.width_px), readGolden(defaults[c.name].rasters[i]));
  });
}
