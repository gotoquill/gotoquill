"""Exercise classification boundaries, real Git diffs and aggregate failure paths."""
import copy
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from ci_filter import AREAS, changed_paths, main, select
from ci_required import expected_jobs, verify

class ClassificationTests(unittest.TestCase):

    def test_docs_are_light_on_pr_and_main(self):
        result = select(['docs/guide.md', 'AGENTS.md', '.github/ISSUE_TEMPLATE/bug.yml'])
        self.assertEqual(result['heavy'], 'false')
        self.assertEqual(json.loads(result['python-versions']), ['3.10', '3.13'])

    def test_unknown_locks_and_ci_select_all_with_two_versions(self):
        for path in ('new/runtime.bin', '.gitignore', 'uv.lock', 'pyproject.toml', 'requirements-dev.txt', 'packages/ts/package-lock.json', '.github/workflows/ci.yml', '.github/scripts/ci_filter.py', '.github/actions/install/action.yml', 'tests/conftest.py', 'packages/conformance/fixtures/hello.pdf'):
            with self.subTest(path=path):
                result = select([path])
                for key in ('python', 'ts', 'contracts'):
                    self.assertEqual(result[key], 'true')
                self.assertEqual(result['full'], 'false')
                self.assertEqual(len(json.loads(result['python-versions'])), 2)

    def test_engine_and_golden_generator_select_consumers(self):
        for path in ('packages/engine/src/pdf.ts', 'packages/engine/package.json',
                     'packages/engine/test/parity.test.ts', 'scripts/ts-goldens/generate_goldens.py'):
            selected = select([path])
            for area in ('python', 'ts', 'contracts'):
                self.assertEqual(selected[area], 'true')

    def test_local_parity_and_guard_select_both_runtimes(self):
        for path in ('tests/parity/test_cli.py', 'tests/parity/network-guard.cjs',
                     'tests/local-only-policy.json', 'tests/test_local_only_guard.py',
                     'tests/e2e/mcp_apps_host/host.test.mjs', 'gotoquill/static/sign.html'):
            selected = select([path])
            for area in ('python', 'ts'):
                self.assertEqual(selected[area], 'true', path)

    def test_python_ts_and_shared_protocol(self):
        python = select(['gotoquill/notify.py'])
        self.assertEqual(python['python'], 'true')
        self.assertEqual(python['ts'], 'true')
        ts = select(['packages/ts/src/pdf.ts'])
        self.assertEqual(ts['ts'], 'true')
        self.assertEqual(ts['python'], 'false')
        for path in ('web/index.html', 'schemas/functions.json'):
            shared = select([path])
            self.assertEqual(shared['python'], 'true')
            self.assertEqual(shared['ts'], 'true')

    def test_contract_and_packaged_markdown_exceptions(self):
        notice = select(['NOTICE'])
        self.assertEqual(json.loads(notice['contract-tests']), ['tests/test_legal_notices.py'])
        self.assertEqual(notice['python'], 'false')
        mixed = select(['docs/guide.md', 'packages/ts/src/pdf.ts', 'README.md'])
        self.assertEqual(mixed['ts'], 'true')
        self.assertEqual(mixed['contracts'], 'true')

    def test_full_events_and_reusable_tag_caller(self):
        with tempfile.TemporaryDirectory() as directory:
            event = Path(directory, 'event.json')
            event.write_text('{}')
            for name, force in (('schedule', 'false'), ('workflow_dispatch', 'false'), ('push', 'true')):
                output = Path(directory, 'output')
                output.write_text('')
                with patch.dict(os.environ, GITHUB_EVENT_NAME=name, GITHUB_EVENT_PATH=str(event), GITHUB_OUTPUT=str(output), FORCE_FULL=force), patch('sys.argv', ['ci_filter.py']):
                    main()
                values = dict((line.split('=', 1) for line in output.read_text().splitlines()))
                self.assertEqual(values['full'], 'true')
                self.assertEqual(len(json.loads(values['python-versions'])), 4)

    def test_real_git_diff_renames_deletions_and_unusual_filenames(self):
        with tempfile.TemporaryDirectory() as directory:

            def git(*args):
                return subprocess.check_output(['git', '-C', directory, *args], stderr=subprocess.DEVNULL).decode().strip()
            git('init')
            git('config', 'user.name', 'Dana Cohen')
            git('config', 'user.email', 'ci@example.invalid')
            Path(directory, 'docs').mkdir()
            Path(directory, 'README.md').write_text('old notice')
            Path(directory, 'docs/deleted.md').write_text('deleted')
            git('add', '.')
            git('commit', '-m', 'base')
            base = git('rev-parse', 'HEAD')
            Path(directory, 'README.md').rename(Path(directory, 'docs/renamed\nnotice.md'))
            Path(directory, 'docs/deleted.md').unlink()
            Path(directory, 'docs/new space.md').write_text('new')
            git('add', '-A')
            git('commit', '-m', 'head')
            head = git('rev-parse', 'HEAD')
            previous = os.getcwd()
            try:
                os.chdir(directory)
                for event, name in (({'before': base}, 'push'), ({'pull_request': {'base': {'sha': base}}}, 'pull_request')):
                    paths = changed_paths(event, name, head)
                    self.assertEqual(set(paths), {'README.md', 'docs/renamed\nnotice.md', 'docs/deleted.md', 'docs/new space.md'})
                    self.assertEqual(select(paths)['contracts'], 'true')
                    self.assertEqual(select(paths)['full'], 'false')
                with self.assertRaises(ValueError):
                    changed_paths({'before': '0' * 40}, 'push', head)
                with self.assertRaises(subprocess.CalledProcessError):
                    changed_paths({'before': 'a' * 40}, 'push', head)
                with self.assertRaises(ValueError):
                    changed_paths({}, 'unknown', head)
            finally:
                os.chdir(previous)

class AggregateTests(unittest.TestCase):

    @staticmethod
    def needs(paths, full=False):
        outputs = select(paths, full=full)
        return {'setup': {'result': 'success', 'outputs': outputs}, **{job: {'result': 'success' if chosen else 'skipped'} for job, chosen in expected_jobs(outputs).items()}}

    def test_valid_docs_area_and_full_results(self):
        for paths, full in ((['docs/guide.md'], False), (['README.md'], False), (['gotoquill/core.py'], False), ([], True)):
            verify(self.needs(paths, full))

    def test_failed_cancelled_skipped_or_missing_selected_job_fails(self):
        good = self.needs([], True)
        for job in good:
            for result in ('failure', 'cancelled', 'skipped'):
                if good[job]['result'] == 'skipped':
                    continue
                bad = copy.deepcopy(good)
                bad[job]['result'] = result
                with self.subTest(job=job, result=result), self.assertRaises(ValueError):
                    verify(bad)
            bad = copy.deepcopy(good)
            del bad[job]
            with self.assertRaises(ValueError):
                verify(bad)

    def test_bad_setup_outputs_and_unselected_failures_fail(self):
        good = self.needs(['docs/guide.md'])
        for key in good['setup']['outputs']:
            bad = copy.deepcopy(good)
            del bad['setup']['outputs'][key]
            with self.subTest(key=key), self.assertRaises((ValueError, KeyError)):
                verify(bad)
        for result in ('failure', 'cancelled', 'success'):
            bad = copy.deepcopy(good)
            bad['test']['result'] = result
            with self.assertRaises(ValueError):
                verify(bad)
if __name__ == '__main__':
    unittest.main()
