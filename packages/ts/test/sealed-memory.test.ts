import { describe } from 'node:test';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { MemoryRelay, setRelay } from "../src/relay.js";
import { createSealedRequest, applyResponseObj, sealedStatus } from "../src/sealed.js";
import { aad, seal, unseal, b64uDecode } from "../src/crypto.js";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function samplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("Sealed test", { x: 72, y: 700, size: 14, font });
  return Buffer.from(await doc.save());
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAASwAAABkCAYAAAA8AQ3AAAACSElEQVR4nO3dS2rrQBBAUeUNvQQvyQvOkrKETP1GDQZ1LNnWp6vqnFEGAfXtggITi0wTAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACM5HK93c8+w5H05lat99/ZBzjD5Xq7Vxq03twq9ZZcWE2lQU+T3uwq9JZeWE2FQT/Sm1vmXgvrQeZB9+jNLWPv19kHOMPaIf7+fKe4H719euMJH/CJSoOeJr1/0RtH2INvqcKgH+nt0zu+cAfeU+ZB9+jt0zuuMAc9UsZBP6O3T+94Nj/g5Xq7RwhfI9Og19Dbp3ccuyys9vPI4a/IMOhX6O3Te75dF9Y0jRn9rjWD1huX3rnRendfWM1o4Z+IOOhP6J3Te47DFlYzSvgWIg16C3rn9B5rl4e/+jrA2ZfwKb3P6Y1l5N5dHzRy+B70Pqc3lhF7d3/AOy9fRh603mV64xit97CLHC18b3qX6Y1jlN7DL3CU8KPoXaY3jrM/Jg5xcZG/yPYOvX16Y3rWm3JhNQbdpzcmvckXVhPh+yBb0junN649X88b+pIqD/oveuOq2FtqYTUVB730O3rjqta7pVCXUm3Qeuf01hbyMqoNWu+c3prCXoK/wPTpjala77vCx1cbtN4+vTWkia42aL19enNL85+ff3++vyoNT29u1XrXSrOwmmqD1ptbtd4l6RZWU23QenOr1lve5Xq7v/NmfVR6c6vWCwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAEP8B419EyggVCP4AAAAASUVORK5CYII=",
  "base64",
);

describe("sealed memory relay", () => {
  it("create -> reply -> completed", async () => {
    process.env.GOTOQUILL_CONFIG_DIR = process.env.GOTOQUILL_DATA_DIR = mkdtempSync(join(tmpdir(), "gq-"));
    const relay = new MemoryRelay();
    setRelay(relay);
    const pdf = await samplePdf();
    const created = await createSealedRequest({
      pdfBytes: pdf,
      outputPath: join(process.env.GOTOQUILL_DATA_DIR!, "signed.pdf"),
      documentName: "mem.pdf",
      signerName: "Bob",
      dateFormat: "DD/MM/YYYY",
      placements: [{ kind: "signature", page: 1, x: 72, y: 100, width: 200, height: 60 }],
      skipPageRasters: true,
      pageBase: "https://example.test/sign",
    });
    assert.equal(created.status, "pending");
    assert.ok(String(created.sign_url).includes("#"));

    const frag = new URLSearchParams(String(created.sign_url).split("#")[1]);
    const q = frag.get("q")!;
    const a = frag.get("a")!;
    const key = b64uDecode(frag.get("k")!);
    const blobs = await relay.fetch(q);
    assert.equal(blobs.length, 1);
    const payload = JSON.parse(unseal(key, blobs[0], aad("request", q)).toString());
    const D = payload.data;
    assert.equal(D.boxes[0].date_format, "DD/MM/YYYY");

    const sigSha = createHash("sha256").update(TINY_PNG).digest("hex");
    const clientTs = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const method = "drawn";
    const msg = ["gotoquill/v1", D.request_id, D.original_sha256, sigSha, method, "", "Bob", clientTs].join("|");
    const proof = createHmac("sha256", Buffer.from(D.key, "hex")).update(msg).digest("hex");
    const resp = {
      type: "gotoquill-response",
      version: 1,
      request_id: D.request_id,
      original_sha256: D.original_sha256,
      client_timestamp: clientTs,
      decision: "sign",
      date_format: "MM/DD/YYYY",
      date_text: "11/27/2026",
      signature_png: "data:image/png;base64," + TINY_PNG.toString("base64"),
      method,
      typed_name: "",
      signer_name: "Bob",
      consent: true,
      consent_text: D.consent_text,
      proof,
    };
    const reply = seal(key, Buffer.from(JSON.stringify(resp)), aad("reply", a));
    await relay.publish(a, reply, "reply.bin");

    const st = await sealedStatus(String(created.request_id), 2);
    assert.equal(st.status, "completed");
    assert.ok(st.signed_pdf_path || st.signed_pdf_base64);
  });
});

it('v3 color and separate initials are authenticated, legacy proofs cannot add them', async () => {
  const { proofMessageV3, hmacSha256Hex } = await import('../src/crypto.js');
  process.env.GOTOQUILL_CONFIG_DIR = process.env.GOTOQUILL_DATA_DIR = mkdtempSync(join(tmpdir(), 'gq-ink-'));
  const relay = new MemoryRelay(); setRelay(relay);
  const request = await createSealedRequest({pdfBytes:await samplePdf(),outputPath:join(process.env.GOTOQUILL_DATA_DIR!,"signed.pdf"),documentName:'Sample contract.pdf',signerName:'Dana Cohen',placements:[{kind:'signature',page:1,x:72,y:100,width:200,height:60},{kind:'initials',page:1,x:72,y:200,width:60,height:30}],skipPageRasters:true,pageBase:'https://example.test/sign'});
  const frag=new URLSearchParams(String(request.sign_url).split('#')[1]),q=frag.get('q')!,key=b64uDecode(frag.get('k')!);
  const D=JSON.parse(unseal(key,(await relay.fetch(q))[0],aad('request',q)).toString()).data;
  const sha=createHash('sha256').update(TINY_PNG).digest('hex');
  const response:any={type:'gotoquill-response',version:1,proof_version:3,request_id:D.request_id,original_sha256:D.original_sha256,client_timestamp:new Date().toISOString(),decision:'sign',signature_png:TINY_PNG.toString('base64'),initials_png_base64:TINY_PNG.toString('base64'),method:'drawn',signer_name:'Dana Cohen',consent:true,consent_text:D.consent_text,appearance:{version:1,ink_color:'blue',pen_thickness:'thin'}};
  response.proof=hmacSha256Hex(Buffer.from(D.key,'hex'),proofMessageV3(D.request_id,D.original_sha256,sha,sha,response,[],D.consent_text));
  for(const change of [{appearance:{version:1,ink_color:'blue'}},{appearance:{version:1,ink_color:'blue',pen_thickness:'bold'}},{appearance:{version:1,ink_color:'black'}},{initials_png_base64:undefined},{proof_version:1}])await assert.rejects(()=>applyResponseObj(D.request_id,{...response,...change}),/proof/);
  const result=await applyResponseObj(D.request_id,response);
  assert.equal(result.status,'completed');
});
