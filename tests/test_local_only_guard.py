"""Closed Local source/network boundary; exceptions require explicit review.

Network entry points are pinned by source line and count, not whole-file waivers.
Vendored libraries are immutable hash pins: they contain generic network loaders,
but the signing pages embed their bytes and browser tests deny remote requests.
"""
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
POLICY = ROOT / 'tests/local-only-policy.json'
FORBIDDEN = re.compile(r'gotoquill\.com|workers\.dev|cloudflare|wrang[l]er|durable\s*object|\b(?:R2(?:Bucket|Object)?|KV(?:Namespace)?)\b|\binvit(?:e[ds]?|ations?)(?=\W|_|$)|multi[-_ ]?signer', re.I)
NETWORK = re.compile(r'\b(?:fetch|XMLHttpRequest|WebSocket)\s*\(|\bimport\s*\(|\b(?:request|connect|lookup|resolve4|resolve6)\s*\(')
ANCHOR = re.compile(r'<a\s+href="https://gotoquill\.com/privacy/(?:he/|#local)?"\s+target="_blank"\s+rel="noopener noreferrer">[^<]*</a>')


def violations(name, text, policy):
    text = ANCHOR.sub('', text)
    found = ['forbidden term'] if FORBIDDEN.search(text) else []
    actual = Counter(line.strip() for line in text.splitlines() if NETWORK.search(line))
    allowed = Counter(policy.get('network_lines', {}).get(name, []))
    if actual != allowed:
        found.append('unreviewed network entry point')
    if re.search(r'(?:src|href)\s*=\s*["\']https?://', text, re.I):
        # Ordinary local documentation anchors are allowed, executable loads are not.
        without_links = re.sub(r'<a\b[^>]*>.*?</a>', '', text, flags=re.S)
        if re.search(r'(?:src|href)\s*=\s*["\']https?://', without_links, re.I):
            found.append('remote asset')
    return found


def test_local_source_boundary():
    policy = json.loads(POLICY.read_text())
    paths = []
    for directory in ('packages/engine', 'packages/ts/src', 'packages/ts/assets', 'gotoquill/static', 'web'):
        paths.extend(p for p in (ROOT / directory).rglob('*') if p.is_file()
                     and not {'node_modules', 'dist', '.git'} & set(p.parts))
    paths.extend(ROOT / name for name in ('gotoquill/_engine.py',))
    assert paths
    for path in paths:
        name = path.relative_to(ROOT).as_posix()
        canonical = name.removeprefix('packages/ts/assets/') if name.startswith('packages/ts/assets/') else name
        if canonical.startswith('static/'):
            canonical = 'gotoquill/' + canonical
        if '/vendor/' in canonical:
            assert hashlib.sha256(path.read_bytes()).hexdigest() == policy['vendor_sha256'].get(canonical), name
            continue
        if path.suffix in ('.png', '.pdf', '.wasm'):
            continue
        assert not violations(canonical, path.read_text(), policy), name


def test_guard_rejects_new_network_calls_and_host_mentions():
    policy = json.loads(POLICY.read_text())
    for source in ('fetch("https://example.invalid")', 'new XMLHttpRequest()',
                   'new WebSocket("wss://example.invalid")', 'import("https://example.invalid/a.js")',
                   'const host = "mcp.' + 'gotoquill.com"', '<script src="https://example.invalid/a.js"></script>',
                   'fetch("https://gotoquill.com/privacy/")', 'Durable' + ' Object', 'R2Bucket', 'KVNamespace', 'invite_other_signers', 'invite', 'multi-signer'):
        assert violations('packages/engine/src/new.ts', source, policy)


def test_network_preload_blocks_before_io(tmp_path):
    import os
    import shutil
    import subprocess
    import pytest
    if not shutil.which('node'):
        pytest.skip('Node required for network guard self-test')
    log = tmp_path / 'network.jsonl'
    script = '''
const assert = require('node:assert/strict');
const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');
const http = require('node:http');
const https = require('node:https');
const host = 'mcp.' + 'gotoquill.com';
for (const attempt of [
  () => fetch('https://' + host),
  () => net.connect({host, port: 443}),
  () => net.connect(443, host),
  () => tls.connect({host, port: 443}),
  () => dns.lookup(host, () => {}),
  () => dns.promises.lookup(host),
  () => dns.resolve4(host, () => {}),
  () => http.get('http://' + host),
  () => https.get('https://' + host),
  () => net.connect({host: '127.999.1.1', port: 80}),
]) assert.throws(attempt, /network guard blocked/);
'''
    subprocess.run(['node', '--require', str(ROOT / 'tests/parity/network-guard.cjs'), '-e', script],
                   env={**os.environ, 'GOTOQUILL_NETWORK_LOG': str(log)}, check=True, timeout=15)
    entries = [json.loads(line) for line in log.read_text().splitlines()]
    assert entries[0] == {'kind': 'installed'}
    assert len(entries) == 11 and all(not e['allowed'] for e in entries[1:])


def test_bundle_input_graph_is_local_and_has_no_native_runtime():
    import pytest
    path = ROOT / 'packages/ts/dist/bundle-meta.json'
    if not path.exists():
        pytest.skip('Run npm run bundle to check the generated bundle input graph')
    meta = json.loads(path.read_text())
    for name in meta['inputs']:
        assert not re.search(r'(?:^|/)(?:cloud|sharp|wrang[l]er|workerd)/|\.node$', name), name
        if 'node_modules/' not in name:
            assert name.startswith(('src/', '../engine/dist/')), name
    assert any('@embedpdf/pdfium/' in name for name in meta['inputs'])
    assert any('@jsquash/webp/' in name for name in meta['inputs'])
    assert any('@jsquash/jpeg/' in name for name in meta['inputs'])
    for output in meta['outputs'].values():
        for entry in output['imports']:
            assert entry['path'].startswith('node:') or entry['path'] in {
                'fs', 'path', 'crypto', 'util', 'stream', 'zlib', 'events', 'buffer',
                'assert', 'http', 'https', 'url', 'os', 'tty', 'net', 'tls', 'module',
            }, entry
