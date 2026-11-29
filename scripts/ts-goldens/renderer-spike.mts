/** Run each backend in a fresh process; the alternate packages live outside this repo. */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const method=process.argv[2]||'pdfium';
const require=createRequire((process.argv[3]||'/tmp/gq-render-spike')+'/package.json');
const pdf=readFileSync(new URL('../../packages/conformance/golden/fixtures/english-contract.pdf',import.meta.url));
const initialRss=process.memoryUsage().rss;
const start=performance.now();
let render:()=>Promise<Uint8Array>;
if(method==='pdfium') {
 const {renderPagePng}=await import('../../packages/ts/src/render.js');
 render=()=>renderPagePng(pdf,1,1000);
} else {
 const {createCanvas}=require('@napi-rs/canvas');
 const {getDocument}=await import(require.resolve('pdfjs-dist/legacy/build/pdf.mjs'));
 render=async()=>{
  const doc=await getDocument({data:new Uint8Array(pdf),useSystemFonts:true,isEvalSupported:false,standardFontDataUrl:require.resolve('pdfjs-dist/package.json').replace('package.json','standard_fonts/')}).promise;
  try {
   const page=await doc.getPage(1);
   const viewport=page.getViewport({scale:1000/page.getViewport({scale:1}).width});
   const canvas=createCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
   await page.render({canvasContext:canvas.getContext('2d'),viewport,canvas}).promise;
   return canvas.toBuffer('image/png');
  } finally { await doc.destroy(); }
 };
}
const first=await render();
const cold=performance.now()-start;
const times=[];
for(let i=0;i<30;i++){const t=performance.now();await render();times.push(performance.now()-t);}
times.sort((a,b)=>a-b);
console.log(JSON.stringify({method,node:process.version,pages:30,width:1000,cold_ms:cold,median_ms:times[15],p95_ms:times[28],rss_mib:process.memoryUsage().rss/2**20,rss_delta_mib:(process.memoryUsage().rss-initialRss)/2**20,max_rss_mib:process.resourceUsage().maxRSS/1024,png_bytes:first.length},null,2));
