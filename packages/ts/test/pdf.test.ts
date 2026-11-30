import { describe } from 'node:test';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { stampPdf, inspectPdf, sha256 } from "../src/pdf.js";

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Test", { x: 72, y: 720, size: 14, font, color: rgb(0, 0, 0) });
  return doc.save();
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAASwAAABkCAYAAAA8AQ3AAAACSElEQVR4nO3dS2rrQBBAUeUNvQQvyQvOkrKETP1GDQZ1LNnWp6vqnFEGAfXtggITi0wTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACM5HK93c8+w5H05lat99/ZBzjD5Xq7Vxq03twq9ZZcWE2lQU+T3uwq9JZeWE2FQT/Sm1vmXgvrQeZB9+jNLWPv19kHOMPaIf7+fKe4H719euMJH/CJSoOeJr1/0RtH2INvqcKgH+nt0zu+cAfeU+ZB9+jt0zuuMAc9UsZBP6O3T+94Nj/g5Xq7RwhfI9Og19Dbp3ccuyys9vPI4a/IMOhX6O3Te75dF9Y0jRn9rjWD1huX3rnRendfWM1o4Z+IOOhP6J3Te47DFlYzSvgWIg16C3rn9B5rl4e/+jrA2ZfwKb3P6Y1l5N5dHzRy+B70Pqc3lhF7d3/AOy9fRh603mV64xit97CLHC18b3qX6Y1jlN7DL3CU8KPoXaY3jrM/Jg5xcZG/yPYOvX16Y3rWm3JhNQbdpzcmvckXVhPh+yBb0junN649X88b+pIqD/oveuOq2FtqYTUVB730O3rjqta7pVCXUm3Qeuf01hbyMqoNWu+c3prCXoK/wPTpjala77vCx1cbtN4+vTWkia42aL19enNL85+ff3++vyoNT29u1XrXSrOwmmqD1ptbtd4l6RZWU23QenOr1lve5Xq7v/NmfVR6c6vWCwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAEP8B419EyggVCP4AAAAASUVORK5CYII=",
  "base64",
);

describe("pdf", () => {
  it("inspect + stamp", async () => {
    const pdf = await samplePdf();
    const info = await inspectPdf(pdf);
    assert.equal(info.page_count, 1);
    const signed = await stampPdf({
      pdfBytes: pdf,
      placements: [{ kind: "signature", page: 1, x: 72, y: 100, width: 180, height: 50 }],
      signaturePng: TINY_PNG,
      signedAt: new Date(),
      signerName: "Ada",
      requestId: "req_test",
      signer: { typed_name: "Ada" },
      signedByLine: true,
    });
    assert.equal(Buffer.from(signed.subarray(0, 4)).toString(), "%PDF");
    assert.notEqual(sha256(signed), sha256(pdf));
  });
});

it('stamps independent initials PNGs and keeps dates black', async () => {
  const { readFileSync } = await import('node:fs');
  const { PDFRawStream, PDFName, PDFArray, decodePDFRawStream } = await import('pdf-lib');
  const blueInitials=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAUCAYAAAC07qxWAAAAK0lEQVR4nGMUtStlYGBgaGBgYKhnwANYGBgY/uNTAANMxCgaVTiqcMgqBADzUwLwfMwIgQAAAABJRU5ErkJggg==','base64');
  const signature=readFileSync(new URL('../../conformance/fixtures/sig.png',import.meta.url));
  const bytes=await stampPdf({pdfBytes:await samplePdf(),placements:[{kind:'signature',x:50,y:100,width:180,height:50},{kind:'initials',x:50,y:180,width:60,height:30},{kind:'date',x:50,y:240,width:150,height:30}],signaturePng:signature,initialsPng:blueInitials,appearance:{version:1,ink_color:'blue',pen_thickness:'bold'},signedAt:new Date('2026-11-26'),requestId:'req_color',signerName:'Dana Cohen'});
  const doc=await PDFDocument.load(bytes);
  const images=doc.context.enumerateIndirectObjects().map(([,o])=>o).filter((o):o is InstanceType<typeof PDFRawStream>=>o instanceof PDFRawStream && o.dict.get(PDFName.of('ColorSpace'))?.toString()==='/DeviceRGB');
  assert.equal(images.length,2);
  const initials=images.find(im=>im.dict.get(PDFName.of('Height'))?.toString()==='20')!;
  assert.ok(initials);
  const initialPixels=decodePDFRawStream(initials).decode();
  assert.deepEqual([...initialPixels.slice(6,9)],[21,62,117]);
  const mask=doc.context.lookup(initials.dict.get(PDFName.of('SMask'))!) as InstanceType<typeof PDFRawStream>;
  assert.deepEqual([...decodePDFRawStream(mask).decode().slice(0,3)],[0,128,255]);
  const contents=doc.getPage(0).node.Contents() as InstanceType<typeof PDFArray>;
  const ops=contents.asArray().map(ref=>Buffer.from(decodePDFRawStream(doc.context.lookup(ref) as InstanceType<typeof PDFRawStream>).decode()).toString()).join('\n');
  assert.match(ops,/0 0 0 rg/);
});

import UPNGModule from "@pdf-lib/upng";
const UPNG = (UPNGModule as unknown as { default: typeof UPNGModule }).default || UPNGModule;
import { signingDate, trimSignature } from '../src/pdf.js';
import { PDFRawStream, decodePDFRawStream } from 'pdf-lib';

it('uses numeric dates in the signer zone independently of the server zone', () => {
  const when=new Date('2026-11-26T22:30:00Z');
  const old=process.env.TZ;
  try {
    process.env.TZ='America/Los_Angeles';
    assert.equal(signingDate(when,{timezone:'Asia/Jerusalem',locale:'he-IL'}),'27/11/2026');
    assert.equal(signingDate(when,{timezone:'Asia/Jerusalem',utc_offset_minutes:-300,locale:'en-US'}),'11/27/2026');
    assert.equal(signingDate(when,{utc_offset_minutes:120},'YYYY-MM-DD'),'2026-11-27');
    assert.equal(signingDate(when,{utc_offset_minutes:120},'%m/%d/%Y'),'11/27/2026');
    assert.equal(signingDate(when,{date_format:'MM/DD/YYYY',date_text:'11/27/2026'},'YYYY-MM-DD'),'11/27/2026');
    for(const text of ['Nov 27, 2026','31/02/2026','01/01/1800','27-11-2026']) {
      assert.throws(()=>signingDate(when,{date_format:'DD/MM/YYYY',date_text:text}));
    }
  } finally { if(old===undefined) delete process.env.TZ; else process.env.TZ=old; }
});

it('trims transparent margins and centers aspect-preserving ink inside padding', async () => {
  const rgba=new Uint8Array(400*160*4);
  for(let y=100;y<120;y++)for(let x=15;x<115;x++)rgba.set([11,26,74,255],(y*400+x)*4);
  const png=new Uint8Array(UPNG.encode([rgba.buffer],400,160,0));
  const trimmed=UPNG.decode(trimSignature(png).buffer as ArrayBuffer);
  assert.equal(trimmed.width,100);assert.equal(trimmed.height,20);
  const output=await stampPdf({pdfBytes:await samplePdf(),placements:[{x:100,y:100,width:200,height:60}],signaturePng:png,signedAt:new Date(),requestId:'synthetic'});
  const doc=await PDFDocument.load(output);
  const content=doc.context.enumerateIndirectObjects().filter(([,o])=>o instanceof PDFRawStream)
    .map(([,o])=>{try{return Buffer.from(decodePDFRawStream(o as PDFRawStream).decode()).toString();}catch{return '';}}).join('\n');
  assert.match(content,/1 0 0 1 102 642\.4 cm/);
  assert.match(content,/196 0 0 39\.2 0 0 cm/);
});
