"""Require verified, prebuilt wrapper assets for release wheels and sdists."""
import hashlib
from pathlib import Path
import re

from hatchling.builders.hooks.plugin.interface import BuildHookInterface


class CustomBuildHook(BuildHookInterface):
    def initialize(self, version, build_data):
        # Editable development installs may use Python before Node assets are built.
        if version == 'editable':
            return
        assets = Path(self.root) / 'gotoquill/_ts'
        bundle = assets / 'gotoquill.bundle.mjs'
        digest = assets / 'gotoquill.bundle.sha256'
        if not bundle.is_file() or not digest.is_file():
            raise RuntimeError('Missing wrapper assets: run npm run bundle in packages/ts, then python scripts/build-wrapper-assets.py')
        expected = digest.read_text(encoding='ascii').strip()
        if not re.fullmatch(r'[0-9a-f]{64}', expected) or hashlib.sha256(bundle.read_bytes()).hexdigest() != expected:
            raise RuntimeError('Wrapper asset SHA-256 mismatch; rebuild wrapper assets')
        build_data.setdefault('force_include', {})
        for name in ('gotoquill.bundle.mjs', 'gotoquill.bundle.sha256'):
            build_data['force_include'][str(assets / name)] = 'gotoquill/_ts/' + name
