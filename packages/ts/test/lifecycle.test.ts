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

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ElicitRequestSchema, ElicitationCompleteNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { elicitSigningUrl, URL_ELICITATION_TIMEOUT_MS } from '../src/mcp-stdio.js';
import { fileURLToPath } from 'node:url';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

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


const pending = {request_id:'req_dana', status:'pending', sign_url:'http://127.0.0.1/sign/dana', next_call:{tool:'wait_for_signature'}};

test('URL elicitation uses negotiated capabilities and real SDK request and notification schemas', async t => {
  for (const mode of ['absent','form','accept','decline','cancel','completed','declined','expired','timeout','abort','failure']) await t.test(mode, async () => {
    const server = new Server({name:'gotoquill',version:'1'}, {capabilities:{tools:{}}});
    const client = new Client({name:'Dana desktop',version:'1'}, {capabilities:
      mode === 'absent' ? {} : mode === 'form' ? {elicitation:{form:{}}} : {elicitation:{url:{}}}});
    const seen: any[] = [], notices: any[] = [];
    if (mode !== 'absent') client.setRequestHandler(ElicitRequestSchema, async req => {
      seen.push(req.params);
      if (mode === 'failure') throw new Error('Unavailable');
      if (['accept','decline','cancel'].includes(mode)) return {action:mode as 'accept'|'decline'|'cancel'};
      return new Promise(() => {});
    });
    client.setNotificationHandler(ElicitationCompleteNotificationSchema, n => { notices.push(n.params); });
    let startedId = '', polls = 0, pollSignal: AbortSignal | undefined;
    const controller = new AbortController();
    server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
      const r = await elicitSigningUrl(server, pending, {
        signal:controller.signal, requestId:extra.requestId, timeoutMs:100, pollMs:5,
        onStarted:(_rid,id) => { startedId=id; },
        onTerminal:() => { void server.createElicitationCompletionNotifier(startedId)(); },
        getStatus:async (_rid,signal) => {
          polls++; pollSignal=signal;
          if (mode === 'abort') controller.abort();
          if (['completed','declined','expired'].includes(mode) && polls > 1)
            return {request_id:pending.request_id,status:mode,signed_pdf_path:mode === 'completed' ? '/fixture/Dana signed.pdf' : undefined};
          return pending;
        },
      });
      return {content:[{type:'text',text:JSON.stringify(r)}], structuredContent:r};
    });
    const [a,b] = InMemoryTransport.createLinkedPair();
    try {
      await Promise.all([server.connect(a),client.connect(b)]);
      const r = (await client.callTool({name:'request_signature',arguments:{}})).structuredContent as any;
      if (['absent','form'].includes(mode)) {
        assert.deepEqual(r,pending); assert.equal(seen.length,0); assert.equal(polls,0);
      } else {
        assert.equal(seen.length,1);
        assert.equal(seen[0].mode,'url'); assert.equal(seen[0].url,pending.sign_url);
        assert.equal(seen[0].elicitationId,r.elicitation_id);
        assert.ok(pollSignal?.aborted);
        if (['completed','declined','expired'].includes(mode)) {
          assert.equal(r.status,mode); assert.equal(r.next_call,undefined);
          assert.equal(notices[0].elicitationId,r.elicitation_id);
        } else {
          assert.equal(r.status,'pending'); assert.equal(r.sign_url,pending.sign_url);
          assert.match(r.next,/get_signature_status/); assert.equal(notices.length,0);
          if (['accept','decline','cancel','timeout','abort'].includes(mode))
            assert.equal(r.elicitation_action, mode === 'abort' ? 'cancel' : mode);
        }
      }
    } finally { await client.close(); await server.close(); }
  });
  assert.ok(URL_ELICITATION_TIMEOUT_MS < 100_000);
});

test('file results, errors and already terminal requests do not elicit', async () => {
  const host = {getClientCapabilities:() => ({elicitation:{url:{}}}), elicitInput:async () => { assert.fail('Unexpected elicitation'); }};
  for (const r of [{...pending,sign_url:null},{...pending,status:'completed'},{...pending,error:'Unavailable'}]) {
    assert.equal(await elicitSigningUrl(host,r,{getStatus:async () => { assert.fail('Unexpected poll'); }}),r);
  }
});

// Real stdio protocol and local storage, with no signature or consent submission.
test('stdio signing negotiates URL mode and later notifies completion without cancelling on prompt dismissal', async () => {
  for (const capable of [false,true]) {
    const dir = mkdtempSync(join(tmpdir(),'gq-elicitation-'));
    const client = new Client({name:'Dana desktop',version:'1'}, {capabilities:capable ? {elicitation:{url:{}}} : {}});
    let elicitationId = '', count = 0;
    const notifications: string[] = [];
    if (capable) client.setRequestHandler(ElicitRequestSchema, async req => {
      assert.equal(req.params.mode,'url');
      if (req.params.mode === 'url') {
        assert.equal(new URL(req.params.url).hostname,'127.0.0.1');
        elicitationId=req.params.elicitationId;
      }
      count++;
      return {action:'cancel'};
    });
    client.setNotificationHandler(ElicitationCompleteNotificationSchema, req => {notifications.push(req.params.elicitationId);});
    const env = Object.fromEntries(Object.entries(process.env).filter(([k,v]) => v !== undefined && !/^(GOTOQUILL_|AGENT_SIGN_|NODE_OPTIONS)/.test(k))) as Record<string,string>;
    const transport = new StdioClientTransport({command:process.execPath,
      args:[fileURLToPath(new URL('../dist/cli.js',import.meta.url)),'mcp'], stderr:'pipe',
      env:{...env,GOTOQUILL_DATA_DIR:dir,GOTOQUILL_CONFIG_DIR:dir,GOTOQUILL_NO_KEYRING:'1',GOTOQUILL_OPEN_BROWSER:'0'}});
    try {
      await client.connect(transport);
      const call = async (name:string,args:any) => (await client.callTool({name,arguments:args})).structuredContent as any;
      const r = await call('request_signature', {pdf_path:fileURLToPath(new URL('../../../examples/sample_contract.pdf',import.meta.url)),
        output_path:join(dir,'Dana signed.pdf'), delivery:'page', open_browser:false, wait_seconds:0});
      assert.equal(r.status,'pending'); assert.equal(count,capable ? 1 : 0);
      if (capable) assert.equal(r.elicitation_action,'cancel');
      assert.equal((await call('get_signature_status',{request_id:r.request_id})).status,'pending');
      // Request cancellation is a separate explicit action, never a consequence of dismissing the prompt.
      await call('cancel_request',{request_id:r.request_id});
      if (capable) {
        const deadline=Date.now()+4000;
        while (!notifications.length && Date.now()<deadline) await new Promise(resolve=>setTimeout(resolve,20));
        assert.deepEqual(notifications,[elicitationId]);
      } else assert.deepEqual(notifications,[]);
    } finally { await client.close(); rmSync(dir,{recursive:true,force:true}); }
  }
});
