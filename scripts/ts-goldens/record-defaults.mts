/** Explicit baseline update. This records existing default behavior, never Python expectations. */
import { readFileSync, writeFileSync } from 'node:fs';
import { detectPlacementsWithMeta } from '../../packages/engine/src/placement.js';
import { stampPdf } from '../../packages/engine/src/pdf.js';
import { renderPagePng } from '../../packages/ts/src/render.js';
const dir = new URL('../../packages/conformance/golden/', import.meta.url);
const golden = JSON.parse(readFileSync(new URL('python.json',dir),'utf8'));
const signature=readFileSync(new URL('fixtures/signature.png',dir));
const results: Record<string, unknown>={};
for(const c of golden.cases) {
 const data=readFileSync(new URL('../'+c.fixture,dir));
 const detection=await detectPlacementsWithMeta(data);
 const stamped=await stampPdf(data,c.stamp_placements,signature,signature,{signerName:golden.signer_name,dateIso:'2026-11-29'});
 const rasters=[];
 for(let i=0;i<c.stamped.length;i++) {
  const path=`default-${c.name}-${i+1}.png`;
  writeFileSync(new URL(path,dir),await renderPagePng(stamped,i+1,golden.width_px));rasters.push(path);
 }
 results[c.name]={detection,rasters};
}
writeFileSync(new URL('engine-defaults.json',dir),JSON.stringify(results,null,2)+'\n');
