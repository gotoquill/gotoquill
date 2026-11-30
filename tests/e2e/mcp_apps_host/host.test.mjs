import assert from 'node:assert/strict';
import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const test = sizedTest(import.meta.url);
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const python = process.env.GOTOQUILL_TEST_PYTHON || join(root, '.venv/bin/python');
const screenshots = process.env.GOTOQUILL_SCREENSHOT_DIR || join(root, 'test-artifacts/mcp-apps');
const origin = 'https://host.local';
const unwrap = r => r.structuredContent || JSON.parse(r.content[0].text);

function server(dir) {
  // An isolated HOME/config/data dir prevents access to any real saved signature.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GOTOQUILL_|AGENT_SIGN_)/.test(k)));
  const command = process.env.GOTOQUILL_SERVER_CMD ? JSON.parse(process.env.GOTOQUILL_SERVER_CMD) : [python, '-m', 'gotoquill', 'mcp'];
  const guarded = command[0].endsWith('node') || !!process.env.GOTOQUILL_SERVER_CMD && process.env.GOTOQUILL_ENGINE !== 'python';
  const networkLog = join(dir, 'network.jsonl');
  if (process.env.GOTOQUILL_ENGINE) env.GOTOQUILL_ENGINE = process.env.GOTOQUILL_ENGINE;
  else if (!process.env.GOTOQUILL_SERVER_CMD) env.GOTOQUILL_ENGINE = 'python';
  else delete env.GOTOQUILL_ENGINE;
  if (guarded) {
    env.NODE_OPTIONS = '--require=' + join(root, 'tests/parity/network-guard.cjs');
    env.GOTOQUILL_NETWORK_LOG = networkLog;
  }
  const child = spawn(command[0], command.slice(1), {cwd: root, env: {...env,
    HOME: dir, GOTOQUILL_CONFIG_DIR: join(dir, 'config'), GOTOQUILL_DATA_DIR: join(dir, 'data'),
    GOTOQUILL_NO_KEYRING: '1', GOTOQUILL_OPEN_BROWSER: '0'}, stdio: ['pipe', 'pipe', 'ignore']});
  let buffer = '', id = 0;
  const pending = new Map();
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      if (!line.trim()) continue;
      const message = JSON.parse(line), entry = pending.get(message.id);
      if (entry) { pending.delete(message.id); clearTimeout(entry.timer);
        message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result); }
    }
  });
  const notify = (method, params) => child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n');
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const next = ++id;
    const timer = setTimeout(() => { pending.delete(next); reject(new Error(`${method} timed out`)); }, 10_000);
    pending.set(next, {resolve, reject, timer});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: next, method, params}) + '\n');
  });
  return {rpc, notify, async close() {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(new Error('Server closed')); }
    pending.clear();
    if (child.exitCode === null) {
      const exited = new Promise(r => child.once('exit', r)); child.kill(); await exited;
    }
    if (guarded) {
      const entries = readFileSync(networkLog, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.ok(entries.some(e => e.kind === 'installed'));
      assert.ok(entries.every(e => e.allowed !== false), JSON.stringify(entries));
    }
  }};
}

function fixture(dir, pages, hebrew = false, variant = 'sign') {
  const path = join(dir, `dana-cohen-${pages}-${hebrew ? 'hebrew' : 'english'}-${variant}.pdf`);
  execFileSync(python, ['-c', `
import sys
from reportlab.pdfgen import canvas
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
c = canvas.Canvas(sys.argv[1], pagesize=(595,842))
hebrew = sys.argv[3] == 'true'
if hebrew:
    pdfmetrics.registerFont(TTFont('Hebrew', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'))
for p in range(int(sys.argv[2])):
    c.setFont('Hebrew' if hebrew else 'Helvetica', 11)
    for y in range(800, 150, -16):
        if hebrew:
            c.drawRightString(550, y, 'הסכם לדוגמה עבור דנה כהן בלבד'[::-1])
        else:
            c.drawString(40, y, 'Dana Cohen and Eli Levy: sample agreement, clause %d, page %d.' % (y,p+1))
    if hebrew:
        c.drawRightString(550, 100, 'חתימה'[::-1])
        c.line(300, 98, 510, 98)
    else:
        c.drawString(40, 100, 'Signature: ______________________________')
    c.showPage()
c.save()
`, path, String(pages), String(hebrew)]);
  return path;
}

const hostJs = (await build({stdin: {contents: `
import {AppBridge, PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
const frame = document.querySelector('iframe');
window.events = [];
const bridge = new AppBridge(null, {name:'Local reference host',version:'1'},
  {serverTools:{}, message:{text:{}}, updateModelContext:{}},
  {hostContext:{theme:'light',displayMode:'inline',availableDisplayModes:['inline']}});
bridge.oncalltool = p => window.appCall(p.name, p.arguments || {});
bridge.onmessage = async p => { window.events.push({message:p}); return {}; };
bridge.onupdatemodelcontext = async p => { window.events.push({context:p}); return {}; };
bridge.onsizechange = p => { window.events.push({size:p}); frame.style.height = p.height + 'px'; };
bridge.oninitialized = async () => { window.events.push({initialized:true}); await bridge.sendToolResult(await window.initialResult()); };
await bridge.connect(new PostMessageTransport(frame.contentWindow, frame.contentWindow));
frame.src = '/widget';
`, resolveDir: fileURLToPath(new URL('.', import.meta.url))}, bundle:true, format:'esm', write:false})).outputFiles[0].text;

async function mount(browser, html, initial, call) {
  const page = await browser.newPage({viewport:{width:1280,height:800}, reducedMotion:'reduce'});
  const blocked = [], errors = [], calls = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.exposeFunction('initialResult', () => initial);
  await page.exposeFunction('appCall', async (name, args) => { calls.push(name); return call(name, args); });
  await page.addInitScript(() => {
    window.cspViolations = [];
    document.addEventListener('securitypolicyviolation', e => window.cspViolations.push(e.blockedURI));
  });
  await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin) { blocked.push(request.url()); return route.abort(); }
    if (url.pathname === '/host.js' && request.frame() === page.mainFrame())
      return route.fulfill({body:hostJs, contentType:'text/javascript'});
    if (url.pathname === '/widget' && request.isNavigationRequest())
      return route.fulfill({body:html, contentType:'text/html', headers:{'Content-Security-Policy':
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'"}});
    if (url.pathname === '/' && request.frame() === page.mainFrame())
      return route.fulfill({body:'<iframe sandbox="allow-scripts" style="width:100%;height:700px;border:0"></iframe><script type="module" src="/host.js"></script>', contentType:'text/html'});
    blocked.push(request.url()); return route.abort();
  });
  await page.goto(origin);
  const f = page.frameLocator('iframe');
  await f.locator('body').waitFor();
  return {page, f, calls, async verify() {
    assert.deepEqual(blocked, [], 'The card must never request a network resource');
    assert.deepEqual(errors, [], 'No uncaught script errors');
    const frame = page.frames().find(f => f.url().endsWith('/widget'));
    assert.deepEqual(await frame.evaluate(() => window.cspViolations), [], 'No CSP-blocked resource attempts');
  }};
}

async function draw(page, f) {
  await f.locator('#heroOpen').click();
  const pad = f.locator('#pad'); await pad.scrollIntoViewIfNeeded();
  const b = await pad.boundingBox();
  await page.mouse.move(b.x+50, b.y+70); await page.mouse.down();
  for (let i=0; i<45; i++) await page.mouse.move(b.x+50+i*5, b.y+80+Math.sin(i/3)*25);
  await page.mouse.up();
  await f.locator('#consent').check();
  if (await f.locator('#applyAll').isVisible()) await f.locator('#applyAll').check();
  await f.locator('#submit').click();
}

test('Local card in the reference AppBridge host', {timeout:180_000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'gotoquill-apps-'));
  const srv = server(dir);
  const browser = await chromium.launch({headless:true, args:['--no-sandbox']});
  mkdirSync(screenshots, {recursive:true});
  try {
    await srv.rpc('initialize', {protocolVersion:'2025-06-18', clientInfo:{name:'Local reference host',version:'1'},
      capabilities:{extensions:{'io.modelcontextprotocol/ui':{mimeTypes:['text/html;profile=mcp-app']}}}});
    srv.notify('notifications/initialized');
    const tools = (await srv.rpc('tools/list')).tools;
    for (const resource of (await srv.rpc('resources/list')).resources.filter(r => r.uri.startsWith('ui://'))) {
      assert.equal(resource._meta?.ui?.domain, undefined);
      assert.deepEqual(resource._meta?.ui?.csp || {}, {});
    }
    const resource = (await srv.rpc('resources/read', {uri:'ui://gotoquill/sign.html'})).contents[0];
    const call = async (name, args) => {
      assert(tools.find(t => t.name === name)?._meta?.ui?.visibility?.includes('app'), `App cannot call ${name}`);
      const r = await srv.rpc('tools/call', {name, arguments:args});
      assert(JSON.stringify(r).length < 120_000, `${name} exceeds the 120,000 character budget`);
      return r;
    };
    await t.test('initializes with appInfo and displays host errors', async () => {
      const bad = resource.text.replace("appInfo: {name: 'gotoquill'", "clientInfo: {name: 'gotoquill'");
      const h = await mount(browser, bad, {}, call);
      try {
        await h.f.locator('#closedText').filter({hasText:'appInfo'}).waitFor({timeout:5000});
        assert.equal(await h.page.evaluate(() => window.events.some(e => e.initialized)), false);
        assert.deepEqual(h.calls, []);
        await h.verify();
      } finally { await h.page.close(); }
    });
    await t.test('network guard detects blocked iframe image loads', async () => {
      const leaking = resource.text.replace('</head>',
        '<script>new Image().src="https://network.invalid/fixture.png";</script></head>');
      const h = await mount(browser, leaking, {}, call);
      try {
        const frame = h.page.frames().find(f => f.url().endsWith('/widget'));
        await frame.waitForFunction(() => window.cspViolations.length > 0);
        await assert.rejects(h.verify(), /CSP-blocked resource attempts|never request a network resource/);
      } finally { await h.page.close(); }
    });
    // Pull request profile: fast scenarios only. The 12-page scenario renders and
    // checks the first and last page and the chunked page transport, without the
    // slow all-pages scroll and signing round trip. GOTOQUILL_APPBRIDGE_FULL=1
    // (npm run test:full, run on main and on demand) adds the complete 12-page flow.
    const full = process.env.GOTOQUILL_APPBRIDGE_FULL === '1';
    const scenarios = [{pages:1}, {pages:3}, {pages:12, quick:true}, {pages:1,hebrew:true}, {pages:1,decline:true}, {pages:1,expired:true}];
    if (full) scenarios.push({pages:12});
    for (const scenario of scenarios) {
      const label = scenario.hebrew ? 'hebrew' : scenario.decline ? 'decline' : scenario.expired ? 'expired' : `${scenario.pages}-page${scenario.quick ? '-quick' : ''}`;
      await t.test(label, async () => {
        const path = fixture(dir, scenario.pages, scenario.hebrew, label);
        const start = Date.now();
        const result = await srv.rpc('tools/call', {name:scenario.hebrew ? 'sign_pdf' : 'request_signature',
          arguments:{pdf_path:path,signer_name:'Dana Cohen'}});
        assert(Date.now()-start < 10_000, 'Request must return before the card can render');
        assert(JSON.stringify(result).length < 120_000, 'Initial card result exceeds the size budget');
        const request = unwrap(result);
        assert.equal(request.shown_in_chat, true);
        assert.equal(request.next_call.tool, 'wait_for_signature');
        if (scenario.expired) {
          const statePath=join(dir,'config/file-requests',request.request_id,'state.json');
          if(existsSync(statePath)) { const state=JSON.parse(readFileSync(statePath,'utf8'));state.expires_at='2000-01-01T00:00:00Z';writeFileSync(statePath,JSON.stringify(state)); }
          else execFileSync(python, ['-c',
          "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"UPDATE requests SET expires_at='2000-01-01T00:00:00+00:00' WHERE id=?\",(sys.argv[2],)); c.commit()",
          join(dir,'data/gotoquill.sqlite3'), request.request_id]);        }
        const h = await mount(browser, resource.text, result, call);
        try {
          if (scenario.expired) {
            await h.f.locator('#closedTitle').filter({hasText:'expired'}).waitFor();
            assert(!h.calls.includes('ui_load_page'));
          } else {
            await h.f.locator('#pages > .pg').nth(scenario.pages-1).locator('img').waitFor({state:'attached'});
            const frame = h.page.frames().find(f => f.url().endsWith('/widget'));
            assert.equal(await frame.evaluate(() => document.documentElement.dataset.hostTheme), 'light');
            if (scenario.quick) {
              // Fast 12-page check: every page slot exists, first and last page images decode, and
              // page images arrived through ui_load_page in bounded chunks.
              assert.equal(await h.f.locator('#pages > .pg').count(), scenario.pages);
              for (const index of [0, scenario.pages - 1]) {
                const img = h.f.locator('#pages > .pg').nth(index).locator('img');
                await img.scrollIntoViewIfNeeded();
                await frame.waitForFunction(i => { const el = document.querySelectorAll('#pages > .pg > img')[i]; return el && el.complete && el.naturalWidth > 0; }, index);
              }
              assert(h.calls.includes('ui_load_page'));
              await h.verify();
              return;
            }
            for (const img of await h.f.locator('#pages > .pg > img').all()) await img.scrollIntoViewIfNeeded();
            await frame.waitForFunction(() => [...document.querySelectorAll('#pages > .pg > img')].every(i => i.complete && i.naturalWidth > 0));
            for (const viewport of [{width:390,height:844}, {width:1280,height:800}]) {
              await h.page.setViewportSize(viewport);
              await h.page.waitForTimeout(100);
              const height = await h.page.locator('iframe').evaluate(el => el.getBoundingClientRect().height);
              assert(height > 0 && height <= 720, `Unbounded card height: ${height}`);
              await h.f.locator('#heroOpen').click();
              await h.f.locator('#pad').waitFor({state:'visible'});
              await h.page.keyboard.press('Escape');
            }
            assert(h.calls.includes('ui_load_page'));
            if (scenario.hebrew) assert.match(await h.f.locator('#heroTitle').textContent(), /hebrew/);
            await h.f.locator('#pages > .pg').first().scrollIntoViewIfNeeded();
            if (!scenario.decline) await h.page.screenshot({path:join(screenshots, `${label}-rendered.png`)});
            if (scenario.decline) {
              await h.f.locator('#heroOpen').click();
              await h.f.locator('#decline').click();
              await h.f.locator('#closedTitle').filter({hasText:'Declined'}).waitFor();
            } else {
              await draw(h.page, h.f);
              await h.f.locator('#closedTitle').filter({hasText:'Signed'}).waitFor();
              await h.page.waitForFunction(() => window.events.some(e=>e.message) && window.events.some(e=>e.context));
              await h.page.screenshot({path:join(screenshots, `${label}-signed.png`)});
            }
            assert(h.calls.includes('ui_submit_signature'));
          }
          const status = unwrap(await srv.rpc('tools/call', {name:'wait_for_signature', arguments:{request_id:request.request_id,wait_seconds:2}}));
          assert.equal(status.status, scenario.expired ? 'expired' : scenario.decline ? 'declined' : 'completed');
          if (status.status === 'completed') assert(existsSync(status.signed_pdf_path));
          await h.verify();
        } finally { await h.page.close(); }
      });
    }
  } finally { await browser.close(); await srv.close(); rmSync(dir, {recursive:true,force:true}); }
});
