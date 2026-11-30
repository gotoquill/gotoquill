import { after } from 'node:test';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import { requestSignature, getSignatureStatus, cancelRequest } from "../src/tools.js";
import { submit, shutdown } from "../src/local.js";
import { load } from "../src/store.js";

const root = mkdtempSync(join(tmpdir(), "gq-lifecycle-"));
process.env.GOTOQUILL_CONFIG_DIR = process.env.GOTOQUILL_DATA_DIR = root;
process.env.GOTOQUILL_NO_KEYRING = "1";
process.env.GOTOQUILL_OPEN_BROWSER = "0";
after(() => { shutdown(); rmSync(root, { recursive: true, force: true }); });
async function input() {
  const doc = await PDFDocument.create();
  doc.addPage();
  const path = join(root, "Dana agreement.pdf");
  writeFileSync(path, await doc.save());
  return path;
}

test("abort stops the actual Local wait promptly without cancelling the signing request", async () => {
  const r = await requestSignature({ pdf_path: await input(), delivery: "file" });
  const controller = new AbortController();
  const started = Date.now();
  const wait = getSignatureStatus(r.request_id, 600, { signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(wait, { name: "AbortError" });
  assert.ok(Date.now() - started < 1000);
  assert.equal(load(r.request_id).status, "pending");
  await cancelRequest(r.request_id);
});

test("page submit fires hooks without an MCP watcher and persists preview paths", async () => {
  const marker = join(root, "Dana completion.jsonl");
  const hook = join(root, "completion.cjs");
  writeFileSync(hook, `let text='';process.stdin.on('data',c=>text+=c);process.stdin.on('end',()=>require('node:fs').appendFileSync(${JSON.stringify(marker)},text+'\\n'));`);
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const r = await requestSignature({ pdf_path: await input(), delivery: "page", open_browser: false,
    on_complete_command: `${quote(process.execPath)} ${quote(hook)}` });
  const png = await sharp({ create: { width: 80, height: 30, channels: 4, background: "black" } }).png().toBuffer();
  const [result] = await Promise.all([
    submit(r.sign_token, { decision: "sign", consent: true,
      signature_png_base64: png.toString("base64"), signer_name: "Dana Cohen" }),
    getSignatureStatus(r.request_id, 3),
  ]);
  assert.equal(result.status, "signed");
  for (let i = 0; i < 100 && !existsSync(marker); i++) await delay(20);
  assert.ok(existsSync(marker), "submission must fire hooks without a status poll");
  const status = JSON.parse(readFileSync(marker, "utf8").trim());
  assert.equal(status.status, "completed");
  assert.ok(existsSync(status.signed_pdf_path));
  const state = load(r.request_id);
  assert.equal(state.preview_png_path, r.preview_png_path);
  assert.ok(state.signed_preview_png_paths.length);
  assert.equal(state.audit.saved_signature_reused, false);
  assert.equal(state.audit.saved_for_next_time, false);
  await getSignatureStatus(r.request_id);
  assert.equal(readFileSync(marker, "utf8").trim().split("\n").length, 1);
});

test("browser failure does not auto-wait; successful launch respects a bounded auto-wait", { skip: process.platform !== "linux" }, async () => {
  const oldPath = process.env.PATH;
  const opener = join(root, "xdg-open");
  process.env.PATH = root;
  process.env.GOTOQUILL_PAGE_AUTOWAIT = "0.02";
  try {
    writeFileSync(opener, "#!/bin/sh\nexit 9\n", { mode: 0o700 });
    const failed = await requestSignature({ pdf_path: await input(), delivery: "page", open_browser: true });
    assert.equal(failed.browser_opened, false);
    assert.equal(failed.auto_waited, undefined);
    await cancelRequest(failed.request_id);
    writeFileSync(opener, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const opened = await requestSignature({ pdf_path: await input(), delivery: "page", open_browser: true });
    assert.equal(opened.browser_opened, true);
    assert.equal(opened.auto_waited, true);
    assert.equal(opened.final_status.status, "pending");
    await cancelRequest(opened.request_id);
  } finally {
    process.env.PATH = oldPath;
    delete process.env.GOTOQUILL_PAGE_AUTOWAIT;
  }
});
