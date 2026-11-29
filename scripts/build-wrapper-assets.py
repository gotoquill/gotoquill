#!/usr/bin/env python3
"""Copy the reproducible local bundle into the Python package; never download it."""
import hashlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    source = ROOT / 'packages/ts/dist/gotoquill.bundle.mjs'
    if not source.is_file():
        raise SystemExit('Missing TypeScript bundle; run npm run bundle in packages/ts first')
    data = source.read_bytes()
    if data.startswith(b'#!'):
        raise SystemExit('The wrapper requires a shebang-free ESM bundle')
    target = ROOT / 'gotoquill/_ts'
    target.mkdir(exist_ok=True)
    (target / 'gotoquill.bundle.mjs').write_bytes(data)
    digest = hashlib.sha256(data).hexdigest()
    (target / 'gotoquill.bundle.sha256').write_text(digest + '\n', encoding='ascii')
    print(f'Wrapper assets: {len(data)} bytes; sha256 {digest}')


if __name__ == '__main__':
    main()
