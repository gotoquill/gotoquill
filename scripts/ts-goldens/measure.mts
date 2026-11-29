import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { detectPlacementsWithMeta } from '../../packages/engine/src/placement.js';
import { stampPdf, stampLocalPdf } from '../../packages/engine/src/pdf.js';
import { renderPagePng } from '../../packages/ts/src/render.js';
import { rasterDifference, placementDifferences } from '../../packages/conformance/compare.mjs';

const root = resolve(import.meta.dirname, '../../');
const dir = resolve(root, 'packages/conformance/golden');
const golden = JSON.parse(readFileSync(resolve(dir, 'python.json'), 'utf8'));
const signature = readFileSync(resolve(dir, 'fixtures/signature.png'));
const results = [];
for (const c of golden.cases) {
  const data = readFileSync(resolve(dir, '..', c.fixture));
  const detected = await detectPlacementsWithMeta(data, {compatibility:'python',addDate:true});
  const local = await stampLocalPdf({ pdfBytes: data, placements: c.stamp_placements, signaturePng: signature, initialsPng: signature,
    signerName: golden.signer_name, signedAt: new Date(golden.signed_at), requestId: 'synthetic-golden', signer: {date_format:'DD/MM/YYYY'} });
  const defaults = await stampPdf(data, c.stamp_placements, signature, signature, {signerName: golden.signer_name, dateIso:'2026-11-29'});
  const rasters = [];
  for (let i=0; i<c.stamped.length; i++) {
    const original = await rasterDifference(await renderPagePng(data,i+1,golden.width_px), readFileSync(resolve(dir,c.original[i].file)));
    const actual = await renderPagePng(local,i+1,golden.width_px);
    writeFileSync(`/tmp/gq-${c.name}-${i+1}.png`,actual);
    rasters.push({original, local: await rasterDifference(actual, readFileSync(resolve(dir,c.stamped[i].file))),
      defaults: await rasterDifference(await renderPagePng(defaults,i+1,golden.width_px), readFileSync(resolve(dir,c.stamped[i].file)))});
  }
  results.push({name:c.name,python:c.placements,engine:detected, differences:placementDifferences(detected.placements,c.placements),rasters});
}
for (const c of golden.variants) {
 const data=readFileSync(resolve(dir,'fixtures/english-contract.pdf'));
 const local=await stampLocalPdf({pdfBytes:data,placements:c.placements,signaturePng:c.no_image?null:readFileSync(resolve(dir,'fixtures',c.image)), initialsPng:c.no_image?null:signature,
 signerName:golden.signer_name,signedAt:new Date(golden.signed_at),requestId:'synthetic-golden',signedByLine:c.options.signed_by_line, ...c.options});
 const actual=await renderPagePng(local,1,golden.width_px);
 writeFileSync(`/tmp/gq-${c.name}.png`,actual);
 results.push({name:c.name,rasters:[{local:await rasterDifference(actual,readFileSync(resolve(dir,c.stamped[0].file)))}]});
}
writeFileSync('/tmp/gq-golden-measure.json',JSON.stringify(results,null,2)+'\n');
for (const c of results) console.log(c.name, 'differences' in c ? c.differences : '', c.rasters);
