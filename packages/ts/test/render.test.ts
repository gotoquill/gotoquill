import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { renderPagePng, renderPageImage, pageCount, pageImageChunk, PAGE_CHUNK_BYTES } from '../src/index.js';
import { readGolden, golden, assertRaster } from '../../conformance/suite.mjs';

it('PDFium matches Python rendering, zoom limits and one-based range errors', async () => {
  const bytes = readGolden('fixtures/english-contract.pdf');
  assert.equal(await pageCount(bytes),1);
  for (const [width,expected] of [[-10,119],[0,119],[1,119],[10000,1785]]) {
    assert.equal((await sharp(await renderPagePng(bytes,1,width)).metadata()).width,expected);
  }
  for (const page of [0,-1,2,1.5,NaN]) await assert.rejects(renderPagePng(bytes,page),/page out of range/);
  await assert.rejects(renderPagePng(bytes,1,Infinity),/width must be finite/);
  await assert.rejects(pageCount(new Uint8Array([1,2,3])),/cannot open PDF/);
  const c=golden.cases.find((c:any)=>c.name==='english-contract');
  for(const png of await Promise.all([renderPagePng(bytes,1,700),renderPagePng(bytes,1,700)])) await assertRaster(png,readGolden(c.original[0].file));
});

it('RGB WebP quality 85 and optional JPEG use bounded 48 KiB byte chunks', async () => {
  const data=readGolden('fixtures/english-contract.pdf');
  const webp=await renderPageImage(data,1);
  assert.equal((await sharp(webp).metadata()).format,'webp');
  const jpeg=await renderPageImage(data,1,1000,'jpeg');
  assert.equal((await sharp(jpeg).metadata()).format,'jpeg');
  const bytes=Buffer.concat([webp,Buffer.alloc(120000,73)]);
  const chunks:Buffer[]=[];
  for(let offset=0;offset<bytes.length;) {
    const result=pageImageChunk(bytes,1,offset,999999);
    const raw=Buffer.from(result.data,'base64');
    assert.ok(raw.length<=PAGE_CHUNK_BYTES);
    assert.ok(JSON.stringify(result).length<120000);
    assert.equal(result.byte_length,bytes.length);
    assert.equal(result.mime_type,'image/webp');
    chunks.push(raw);offset=result.next_offset??bytes.length;
  }
  assert.deepEqual(Buffer.concat(chunks),bytes);
  assert.equal(pageImageChunk(bytes,1,bytes.length).next_offset,null);
  for(const [offset,length] of [[-1,1],[0,0],[bytes.length+1,1],[0,1.5]]) assert.throws(()=>pageImageChunk(bytes,1,offset,length));
});

it('WASM lossy pages stay within Python raster tolerance and bounded output size', async () => {
  const { rasterDifference } = await import('../../conformance/compare.mjs');
  for (const name of ['english-contract', 'hebrew-rtl', 'scanned-like']) {
    const c = golden.cases.find((c: any) => c.name === name);
    const pdf = readGolden('fixtures/' + name + '.pdf');
    for (const format of ['webp', 'jpeg'] as const) {
      const encoded = await renderPageImage(pdf, 1, golden.width_px, format);
      const difference = await rasterDifference(encoded, readGolden(c.original[0].file));
      assert.ok(difference.dimensions && difference.mean < 0.004 && difference.ink < 0.06 && difference.changed < 0.005,
        `${name} ${format}: ${JSON.stringify(difference)}`);
      assert.ok(encoded.length < 250000, `${name} ${format}: ${encoded.length} bytes`);
    }
  }
});
