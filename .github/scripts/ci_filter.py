"""Conservative CI selection. No dependencies, network, or GitHub API required."""
import argparse
import fnmatch
import json
import os
from pathlib import Path
import re
import subprocess
AREAS = ('python', 'ts', 'contracts')
CONTRACTS = {'notices': 'tests/test_legal_notices.py'}

def select(paths, *, full=False, large=False, light_dependabot=False):
    selected = set()
    dependency_areas = set()
    contracts = set()
    available = set(('python', 'ts', 'contracts'))

    def all_areas():
        selected.update(available)
        contracts.update(('notices',))
    large = full or large
    if full:
        all_areas()
    for path in paths:
        name = path.rsplit('/', 1)[-1]
        # Only recognized dependency bumps use the reduced checks. Unknown paths
        # still follow the conservative rules below, and full runs take priority.
        if light_dependabot and not (full or large):
            if (name in ('uv.lock', 'pyproject.toml')
                    or fnmatch.fnmatchcase(name, 'requirements*.txt')):
                dependency_areas.add('python')
                continue
            if name in ('package-lock.json', 'package.json'):
                continue
            if path.startswith(('.github/workflows/', '.github/actions/')):
                continue
        # Shared infrastructure and fixtures precede prose allowances.
        if (path.startswith(('.github/workflows/', '.github/actions/', '.github/scripts/',
                             'packages/conformance/fixtures/', 'tests/fixtures/', 'scripts/test-sizes/'))
                or name in ('uv.lock', 'package.json', 'package-lock.json', 'pyproject.toml', 'conftest.py')
                or fnmatch.fnmatchcase(name, 'requirements*.txt')
                or path == 'tests/pdfmake.py'):
            all_areas()
        elif path in ('README.md', 'DISCLAIMER.md', 'THIRD_PARTY_NOTICES.md', 'CLA.md', 'TRADEMARK.md') or ('/' not in path and name.startswith(('LICENSE', 'NOTICE'))):
            selected.add('contracts')
            contracts.add('notices')
        elif path.endswith('.md'):
            pass
        elif path.startswith(('scripts/public-export/', 'scripts/export-public-tree.')):
            all_areas()
        elif (path.startswith(('tests/parity/', 'tests/e2e/mcp_apps_host/', 'gotoquill/static/'))
              or path in ('tests/test_local_only_guard.py', 'tests/local-only-policy.json')):
            selected.update(('python', 'ts'))
        elif path.startswith(('web/', 'schemas/')):
            selected.update(('python', 'ts'))
        elif path.startswith(('gotoquill/', 'tests/')) or path in ('.python-version', 'pytest.ini', 'setup.cfg', 'tox.ini'):
            selected.update(('python', 'ts'))
        elif path.startswith(('packages/engine/', 'scripts/ts-goldens/')):
            selected.update(('python', 'ts', 'contracts'))
            contracts.add('notices')
        elif path.startswith('packages/ts/'):
            selected.add('ts')
        elif path.startswith(('packages/', 'integrations/', 'skills/')):
            all_areas()
        elif path.startswith(('docs/', '.github/ISSUE_TEMPLATE/')) or path.endswith('.md') or path in ('.github/FUNDING.yml', '.github/CODEOWNERS'):
            pass
        else:
            all_areas()
    selected.update(dependency_areas)
    output = {area: str(area in selected).lower() for area in AREAS}
    output.update({'heavy': str(bool(selected)).lower(), 'full': str(full).lower(), 'large': str(large).lower(), 'python-versions': json.dumps(['3.10', '3.11', '3.12', '3.13'] if full else ['3.10', '3.13']), 'contract-tests': json.dumps([CONTRACTS[key] for key in sorted(contracts)])})
    return output

def changed_paths(event, event_name, head):
    if event_name == 'pull_request':
        base = event['pull_request']['base']['sha']
    elif event_name == 'push':
        base = event['before']
    else:
        raise ValueError('Unsupported event without full verification')
    for sha in (base, head):
        if not re.fullmatch('[0-9a-fA-F]{40,64}', sha) or set(sha) == {'0'}:
            raise ValueError('Missing diff history; refusing a light pass')
    result = subprocess.run(['git', 'diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', base, head, '--'], check=True, capture_output=True)
    return [os.fsdecode(p) for p in result.stdout.split(b'\x00') if p]

def event_sizes(event_name, ref, force_full=False):
    # A reusable workflow must never elevate a PR to large/full, even if forced.
    if event_name == 'pull_request':
        return False, False
    full = (event_name in ('schedule', 'workflow_dispatch') or force_full
            or (event_name == 'push' and ref.startswith('refs/tags/')))
    large = full or (event_name == 'push' and ref == 'refs/heads/main')
    return full, large


def main():
    parser = argparse.ArgumentParser()
    args = parser.parse_args()
    event_name = os.environ['GITHUB_EVENT_NAME']
    full, large = event_sizes(event_name, os.environ.get('GITHUB_REF', ''),
                              os.environ.get('FORCE_FULL') == 'true')
    event = json.loads(Path(os.environ['GITHUB_EVENT_PATH']).read_text())
    paths = [] if full else changed_paths(event, event_name, os.environ['GITHUB_SHA'])
    light_dependabot = (event_name == 'pull_request'
                        and os.environ.get('CI_LIGHT_DEPENDABOT') == 'true')
    output = select(paths, light_dependabot=light_dependabot, full=full, large=large)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as stream:
        for key, value in output.items():
            print(f'{key}={value}', file=stream)
    print(json.dumps(output, sort_keys=True))
if __name__ == '__main__':
    main()
