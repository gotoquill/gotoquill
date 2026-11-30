import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stampLocalPdf } from '../src/pdf.js';
import { readGolden, signature, assertRaster } from '../../conformance/suite.mjs';
import { renderPagePng } from '../../ts/src/render.js';

it('runtime engine depends only on pdf-lib and standard web APIs', () => {
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies),['pdf-lib']);
  assert.equal(pkg.license,'Apache-2.0');assert.equal(pkg.private,true);
  const dir=new URL('../src/',import.meta.url);
  for(const file of readdirSync(dir)) {
    const src=readFileSync(new URL(file,dir),'utf8');
    assert.doesNotMatch(src,/from\s+['"]node:|import\(['"]node:|Durabl[e]Object|KVNamespac[e]|ExecutionContext/);
  }
});

it('Local refuses out-of-range pages and does not stamp ID targets', async () => {
  const data=readGolden('fixtures/id-protection.pdf');
  const opts={pdfBytes:data,signaturePng:signature,signedAt:new Date('2026-11-29T15:20:00Z'),requestId:'synthetic-protected',signerName:'Dana Cohen'};
  const bytes=await stampLocalPdf({...opts,placements:[{page:1,x:100,y:275,width:208,height:24}]});
  await assertRaster(await renderPagePng(bytes,1,700),await renderPagePng(data,1,700));
  for(const page of [0,-1,2,1.5]) await assert.rejects(stampLocalPdf({...opts,placements:[{page,x:72,y:500,width:180,height:60}]}),/out of range/);
});
