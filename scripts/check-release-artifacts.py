#!/usr/bin/env python3
"""Inspect local release archives without extracting or printing their contents."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SECRET = re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bnpm_[A-Za-z0-9]{36}\b|\bgh[pousr]_[A-Za-z0-9]{36,}\b')
NPM_FILES = {
    'package/package.json', 'package/README.md', 'package/LICENSE',
    'package/THIRD_PARTY_NOTICES.md', 'package/dist/gotoquill.mjs',
    'package/dist/gotoquill.bundle.mjs',
}


def check(path):
    if path.suffix == '.whl':
        with zipfile.ZipFile(path) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
    else:
        with tarfile.open(path) as archive:
            members = archive.getmembers()
            assert all(m.isfile() or m.isdir() for m in members), 'Nonregular archive member'
            files = {m.name: archive.extractfile(m).read() for m in members if m.isfile()}
            if path.suffix == '.tgz':
                assert archive.getmember('package/dist/gotoquill.mjs').mode & 0o111
    for name, data in files.items():
        assert not name.startswith('/') and '..' not in Path(name).parts, 'Unsafe archive path'
        assert not re.search(r'(^|/)(?:cloud|node_modules|test-artifacts|\.git|\.env)(/|$)', name), name
        assert not SECRET.search(data), 'Potential credential in ' + name
        for marker in (b'mcp.' + b'gotoquill.com', b'cloud/' + b'worker' + b'-ts',
                       b'cloud/' + b'site/', b'Gotoquill ' + b'Cloud'):
            assert marker not in data, 'Private service content in ' + name
    bundles = [data for name, data in files.items() if name.endswith('/gotoquill.bundle.mjs')]
    expected = (ROOT / 'packages/ts/dist/gotoquill.bundle.mjs').read_bytes()
    assert bundles == [expected], 'Archive bundle differs from the locally guarded build'
    digest = hashlib.sha256(expected).hexdigest()
    if path.suffix == '.tgz':
        assert set(files) == NPM_FILES, 'npm allowlist mismatch'
        package = json.loads(files['package/package.json'])
        assert package['name'] == 'gotoquill' and package['version'] == '0.4.2'
        assert package['mcpName'] == 'io.github.gotoquill/gotoquill'
        assert not package.get('private') and not package.get('dependencies')
        assert package['bin'] == {'gotoquill': 'dist/gotoquill.mjs'}
        assert files['package/dist/gotoquill.mjs'] == b"#!/usr/bin/env node\nimport './gotoquill.bundle.mjs';\n"
        for name in NPM_FILES - {'package/package.json'}:
            assert files[name] == (ROOT / 'packages/ts' / name.removeprefix('package/')).read_bytes(), name
    else:
        hashes = [data.decode().strip() for name, data in files.items() if name.endswith('/gotoquill.bundle.sha256')]
        assert hashes == [digest], 'Wrapper hash missing or incorrect'
        assert any(name.endswith('/gotoquill/_engine.py') or name == 'gotoquill/_engine.py' for name in files)
    # Retain third-party copyright notices and generic cross-platform detection.
    # Runtime boundaries are checked by the source/input-graph guard and stdio preload.
    print(f'{path.name}: {len(files)} files; bundle sha256 {digest}; archive checks passed')
    print(f'{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archives', nargs='+', type=Path)
    for artifact in parser.parse_args().archives:
        check(artifact)
