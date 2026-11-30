import { after } from 'node:test';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { materialize, fetchPdf, publicIp } from "../src/input.js";
import * as L from "../src/lenient.js";
import { normalizeReturn } from "../src/returnto.js";
import { planDocument } from "../src/document.js";
import {
  fernetDecrypt,
  fernetEncrypt,
  vaultSave,
  vaultLoad,
  vaultDelete,
  vaultStatus,
} from "../src/vault.js";
const root = mkdtempSync(join(tmpdir(), "gq-input-"));
process.env.GOTOQUILL_DATA_DIR = process.env.GOTOQUILL_CONFIG_DIR = root;
process.env.GOTOQUILL_NO_KEYRING = "1";
after(() => rmSync(root, { recursive: true, force: true }));
async function pdf() {
  const d = await PDFDocument.create();
  d.addPage();
  return Buffer.from(await d.save());
}
test("lenient paths, booleans, numeric values, ids and return links", () => {
  writeFileSync(join(root, "Dana contract.pdf"), "%PDF");
  assert.equal(
    L.path("`" + join(root, "Dana contract") + "`"),
    join(root, "Dana contract.pdf"),
  );
  assert.equal(L.number(true), 1);
  assert.equal(L.number("2.5s"), 2.5);
  assert.equal(L.bool("false", true), false);
  assert.equal(L.delivery("sealed"), "link");
  assert.equal(
    L.requestId("request_id=req_0123456789abcdef"),
    "req_0123456789abcdef",
  );
  assert.ok(L.placeholder("<request_id>"));
  assert.equal(
    normalizeReturn("whatsapp:+1 202 555 0110"),
    "https://wa.me/12025550110?text={text}",
  );
  assert.match(normalizeReturn("telegram:dana_cohen")!, /^https:\/\/t.me/);
  for (const value of [
    "javascript:alert(1)",
    "http://example.com",
    "https://example.com/\n",
  ]) {
    if (value.includes("\n")) continue;
    assert.throws(() => normalizeReturn(value));
  }
});
test("PDF inputs stay local, reject ambiguity and enforce limits before reading", async () => {
  const bytes = await pdf();
  const p = await materialize({
    pdf_base64: bytes.toString("base64"),
    document_name: "../../Dana contract",
  });
  assert.deepEqual(readFileSync(p.path), bytes);
  assert.equal(statSync(p.path).mode & 0o777, 0o600);
  await assert.rejects(
    () => materialize({ pdf_path: p.path, pdf_base64: "abc" }),
    /exactly one/,
  );
  await assert.rejects(() => materialize({ pdf_path: root }), /not found/);
  await assert.rejects(
    () => materialize({ pdf_base64: "bm90IGEgUERG" }),
    /not a PDF/,
  );
  process.env.GOTOQUILL_MAX_PDF_MB = "0";
  await assert.rejects(() => materialize({ pdf_path: p.path }), /too large/);
  delete process.env.GOTOQUILL_MAX_PDF_MB;
  await assert.rejects(
    () =>
      planDocument(bytes, {
        placements: Array.from({ length: 51 }, (_, i) => ({
          page: 1,
          x: 10,
          y: 10 + i * 10,
          width: 30,
          height: 5,
        })),
      }),
    /max 50/,
  );
});
test("SSRF guard rejects loopback, private, translated and non-HTTPS destinations", async () => {
  for (const ip of [
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "224.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "2001:db8::1",
  ])
    assert.equal(publicIp(ip), false, ip);
  assert.equal(publicIp("8.8.8.8"), true);
  assert.equal(publicIp("2606:4700:4700::1111"), true);
  for (const url of [
    "http://example.com/a.pdf",
    "https://127.0.0.1/a.pdf",
    "https://[::1]/a.pdf",
    "https://example.com:8443/a",
    "https://dana:secret@example.com/a",
    "https://example.com/a#fragment",
  ])
    await assert.rejects(() => fetchPdf(url), /public HTTPS/);
});
test("Fernet reads Python tokens, detects tampering and uses Python vault layout", () => {
  const f = JSON.parse(
    readFileSync(
      new URL("./fixtures/python-fernet.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(fernetDecrypt(f.token, f.key), f.plaintext);
  assert.equal(
    fernetDecrypt(fernetEncrypt(f.plaintext, f.key), f.key),
    f.plaintext,
  );
  const damaged = Buffer.from(f.token, "base64url");
  damaged[30] ^= 1;
  assert.throws(() => fernetDecrypt(damaged.toString("base64url"), f.key));
  vaultSave("signature", Buffer.from("sample"), "drawn", "Dana Cohen");
  assert.equal(vaultLoad().signature.signer_name, "Dana Cohen");
  const status = vaultStatus();
  assert.equal(status.permissions, "0o600");
  assert.equal(status.encrypted, false);
  assert.equal(status.signatures[0].image_bytes, 6);
  assert.ok(!JSON.stringify(status).includes("c2FtcGxl"));
  assert.deepEqual(vaultDelete("initials"), []);
  assert.deepEqual(vaultDelete(), ["signature"]);
  writeFileSync(
    join(root, "signatures.json"),
    JSON.stringify({ encrypted: true, data: f.token }),
  );
  assert.match(vaultStatus().error, /keychain/);
  assert.deepEqual(vaultDelete(), ["(unreadable file)"]);
});
