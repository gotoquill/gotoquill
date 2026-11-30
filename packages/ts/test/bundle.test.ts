import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const bundle = join(root, 'packages/ts/dist/gotoquill.bundle.mjs');
test('single file bundle: guarded discovery, embedded card/rendering and synthetic signing receipt', { timeout: 30000 }, async () => {
  assert.ok(existsSync(bundle), 'Run npm run bundle before testing the bundle');
  const dir = mkdtempSync(join(tmpdir(), 'gotoquill-bundle-'));
  const log = join(dir, 'network.jsonl');
  copyFileSync(bundle, join(dir, 'gotoquill.bundle.mjs'));
  assert.deepEqual(readdirSync(dir), ['gotoquill.bundle.mjs']);
  assert.ok(!readFileSync(bundle, 'utf8').startsWith('#!'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GOTOQUILL_|AGENT_SIGN_|NODE_PATH|NODE_OPTIONS)/.test(k)));
  const child = spawn(process.execPath, ['gotoquill.bundle.mjs', 'mcp'], {cwd: dir, env: {
    ...env, NODE_OPTIONS: '--require=' + join(root, 'tests/parity/network-guard.cjs'),
    GOTOQUILL_NETWORK_LOG: log, GOTOQUILL_DATA_DIR: join(dir, 'data'),
    GOTOQUILL_CONFIG_DIR: join(dir, 'config'), GOTOQUILL_NO_KEYRING: '1', GOTOQUILL_OPEN_BROWSER: '0',
  }, stdio: ['pipe', 'pipe', 'pipe']});
  const exited = new Promise(resolve => child.once('exit', resolve));
  let next = 0, buffer = '', errors = '';
  const pending = new Map<number, {resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout}>();
  child.stderr.on('data', data => errors += data);
  child.stdout.on('data', data => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      const message = JSON.parse(line);
      const entry = pending.get(message.id);
      if (entry) {
        clearTimeout(entry.timer); pending.delete(message.id);
        message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result);
      }
    }
  });
  const rpc = (method: string, params: any = {}) => new Promise<any>((resolve, reject) => {
    const id = ++next;
    pending.set(id, {resolve, reject, timer: setTimeout(() => reject(new Error(method + ': ' + errors)), 10000)});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
  const call = async (name: string, args: any) => {
    const result = await rpc('tools/call', {name, arguments: args});
    return result.structuredContent || JSON.parse(result.content[0].text);
  };
  try {
    await rpc('initialize', {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'bundle-smoke', version: '1'}});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
    assert.equal((await rpc('tools/list')).tools.length, 11);
    assert.ok((await rpc('resources/read', {uri: 'ui://gotoquill/sign-v2.html'})).contents[0].text.includes('<html'));
    const request = await call('request_signature', {pdf_path: join(root, 'examples/sample_contract.pdf'), delivery: 'page', output_path: join(dir, 'Dana signed.pdf'), open_browser: false});
    assert.equal(request.status, 'pending');
    const page = await call('ui_load_page', {sign_token: request.sign_token, page: 1});
    assert.ok(page.image_base64 || page.data, JSON.stringify(page));
    // Synthetic fixture only, never a human signature or a real contract.
    const signed = await call('ui_submit_signature', {sign_token: request.sign_token, decision: 'sign',
      signature_png_base64: readFileSync(join(root, 'packages/conformance/golden/fixtures/signature.png')).toString('base64'),
      signer_name: 'Dana Cohen', consent: true});
    assert.equal(signed.status, 'signed');
    const status = await call('get_signature_status', {request_id: request.request_id});
    assert.equal(status.status, 'completed');
    assert.ok(readFileSync(status.signed_pdf_path).subarray(0, 5).equals(Buffer.from('%PDF-')));
    const offline = await call('request_signature', {pdf_path: join(root, 'examples/sample_contract.pdf'), delivery: 'file', html_path: join(dir, 'Dana offline.html')});
    assert.equal(offline.status, 'pending');
    const html = readFileSync(offline.html_path, 'utf8');
    assert.ok(!html.includes('__PDF_LIB__') && html.includes("connect-src 'none'"));
  } finally {
    for (const entry of pending.values()) clearTimeout(entry.timer);
    child.kill(); await exited;
    const entries = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.ok(entries.some(e => e.kind === 'installed'));
    assert.ok(entries.every(e => e.allowed !== false), JSON.stringify(entries));
    rmSync(dir, {recursive: true, force: true});
  }
});
