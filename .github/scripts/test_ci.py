"""Exercise classification boundaries, real Git diffs and aggregate failure paths."""
import copy
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from ci_filter import AREAS, changed_paths, event_sizes, main, select
from ci_required import expected_jobs, verify

class ClassificationTests(unittest.TestCase):
    def test_size_policy_never_promotes_a_pr_even_when_forced(self):
        for ref in ('refs/pull/82/merge', 'refs/heads/main', 'refs/tags/v0.4.0'):
            for force in (False, True):
                self.assertEqual(event_sizes('pull_request', ref, force), (False, False))
        self.assertEqual(event_sizes('push', 'refs/heads/main'), (False, True))
        self.assertEqual(event_sizes('push', 'refs/heads/mvp'), (False, False))
        for event, ref, force in (('workflow_dispatch', '', False), ('schedule', '', False),
                                   ('push', 'refs/tags/v0.4.0', False), ('push', '', True)):
            self.assertEqual(event_sizes(event, ref, force), (True, True))

    def test_docs_are_light_on_pr_and_main(self):
        result = select(['docs/guide.md', 'AGENTS.md', '.github/ISSUE_TEMPLATE/bug.yml'])
        self.assertEqual(result['heavy'], 'false')
        self.assertEqual(json.loads(result['python-versions']), ['3.10', '3.13'])

    def test_markdown_precedes_runtime_and_exporter_selection(self):
        for large in (False, True):
            for path in ('packages/ts/README.md', 'packages/engine/README.md',
                         'examples/README.md', 'tests/parity/README.md', 'packages/conformance/README.md',
                         'skills/gotoquill/SKILL.md', 'integrations/README.md', 'scripts/public-export/README.md',
                         'web/vendor/README.md', 'docs/guide.md'):
                with self.subTest(path=path, large=large):
                    selected = select([path], large=large)
                    self.assertEqual({area for area in AREAS if selected[area] == 'true'}, set())
                    self.assertEqual(selected['heavy'], 'false')
            for path in ('scripts/public-export/overrides/README.md',
                         'scripts/public-export/overrides/examples/langchain-python/README.md'):
                selected = select([path], large=large)
                self.assertEqual({area for area in AREAS if selected[area] == 'true'}, set())
                self.assertEqual(json.loads(selected['contract-tests']), [])
            root = select(['README.md'], large=large)
            self.assertEqual({area for area in AREAS if root[area] == 'true'}, {'contracts'})

    def test_shared_infrastructure_keeps_all_areas_even_in_doc_directories(self):
        for path in ('scripts/export-public-tree.py', 'scripts/export-public-tree.sh',
                     'scripts/public-export/manifest.json', 'scripts/public-export/overrides/server.json',
                     'packages/ts/package.json', 'packages/engine/package-lock.json',
                     'examples/pyproject.toml', 'examples/requirements.txt', 'uv.lock',
                     '.github/workflows/README.md', '.github/actions/README.md', '.github/scripts/README.md',
                     'tests/fixtures/README.md', 'tests/conftest.py', 'tests/pdfmake.py',
                     'scripts/test-sizes/README.md', 'scripts/test-sizes/registry.json'):
            with self.subTest(path=path):
                selected = select([path])
                self.assertTrue(all(selected[area] == 'true' for area in AREAS))
                self.assertEqual(selected['large'], 'false')
                self.assertEqual(selected['full'], 'false')

    def test_main_reads_diff_but_full_events_skip_it(self):
        cases = (
            ('push', 'refs/heads/main', False, False, True),
            ('pull_request', 'refs/pull/94/merge', True, False, False),
            ('workflow_dispatch', 'refs/heads/main', False, True, True),
            ('workflow_call', 'refs/heads/main', True, True, True),
            ('schedule', 'refs/heads/main', False, True, True),
            ('push', 'refs/tags/v0.4.0', False, True, True),
        )
        with tempfile.TemporaryDirectory() as directory:
            event = Path(directory, 'event.json')
            event.write_text('{}')
            output = Path(directory, 'output')
            for name, ref, force, full, large in cases:
                for paths in (['scripts/public-export/overrides/README.md'], ['packages/ts/README.md'],
                              ['scripts/public-export/overrides/README.md', 'packages/ts/README.md'],
                              ['packages/ts/src/pdf.ts'], ['packages/engine/src/pdf.ts']):
                    with self.subTest(event=name, paths=paths):
                        output.write_text('')
                        with patch.dict(os.environ, GITHUB_EVENT_NAME=name, GITHUB_REF=ref,
                                        GITHUB_EVENT_PATH=str(event), GITHUB_OUTPUT=str(output),
                                        GITHUB_SHA='a' * 40, FORCE_FULL=str(force).lower(),
                                        CI_LIGHT_DEPENDABOT='false'), \
                                patch('sys.argv', ['ci_filter.py']), \
                                patch('ci_filter.changed_paths', return_value=paths) as diff:
                            main()
                        values = dict(line.split('=', 1) for line in output.read_text().splitlines())
                        self.assertEqual(values, select([] if full else paths, full=full,
                                                       large=large))
                        if full:
                            diff.assert_not_called()
                            self.assertTrue(all(values[area] == 'true' for area in AREAS))
                        else:
                            diff.assert_called_once_with({}, name, 'a' * 40)
                        expected_jobs(values)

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

    def test_dependabot_dependency_paths_select_only_light_areas(self):
        cases = [
            (['uv.lock'], {'python'}),
            (['pyproject.toml'], {'python'}),
            (['requirements-dev.txt', 'examples/requirements.txt'], {'python'}),
            (['package.json'], set()),
            (['packages/ts/package-lock.json', 'packages/engine/package.json'], set()),
            (['.github/workflows/ci.yml', '.github/actions/install/action.yml'], set()),
            (['uv.lock', 'packages/ts/package.json', '.github/workflows/ci.yml'], {'python'}),
        ]
        for paths, public_areas in cases:
            expected = set(public_areas)
            with self.subTest(paths=paths):
                result = select(paths, light_dependabot=True)
                self.assertEqual({area for area in AREAS if result[area] == 'true'}, expected)
                self.assertEqual(result['full'], 'false')
                self.assertEqual(result['heavy'], str(bool(expected)).lower())
                self.assertEqual(json.loads(result['contract-tests']), [])
                self.assertEqual(json.loads(result['python-versions']), ['3.10', '3.13'])

    def test_dependabot_does_not_hide_unknown_paths_or_full_runs(self):
        for paths in (['new/runtime.bin'], ['.github/scripts/ci_filter.py'],
                      ['uv.lock', 'new/runtime.bin']):
            self.assertEqual(select(paths, light_dependabot=True), select(paths))
        self.assertEqual(select(['uv.lock'], full=True, light_dependabot=True),
                         select([], full=True))

    def test_dependabot_flag_is_explicit_and_only_applies_to_prs(self):
        with tempfile.TemporaryDirectory() as directory:
            event = Path(directory, 'event.json')
            event.write_text('{}')
            output = Path(directory, 'output')
            for name in ('pull_request', 'push'):
                for flag in ('true', 'false', ''):
                    output.write_text('')
                    with patch.dict(os.environ, GITHUB_EVENT_NAME=name, GITHUB_EVENT_PATH=str(event),
                                    GITHUB_OUTPUT=str(output), GITHUB_SHA='a' * 40,
                                    FORCE_FULL='false', CI_LIGHT_DEPENDABOT=flag, GITHUB_REF='refs/heads/mvp'), \
                            patch('sys.argv', ['ci_filter.py']), \
                            patch('ci_filter.changed_paths', return_value=['uv.lock']):
                        main()
                    values = dict(line.split('=', 1) for line in output.read_text().splitlines())
                    self.assertEqual(values, select(['uv.lock'],
                                     light_dependabot=name == 'pull_request' and flag == 'true'))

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

class WorkflowSizeTests(unittest.TestCase):
    def test_workflow_gates_large_and_full_steps_and_preserves_pr_smokes(self):
        workflow = (Path(__file__).resolve().parents[1] / 'workflows/ci.yml').read_text()
        sections = re.split(r'^  ([a-z][a-z0-9-]*):\n', workflow.split('\njobs:\n', 1)[1], flags=re.MULTILINE)
        jobs = dict(zip(sections[1::2], sections[2::2]))
        self.assertIn("if: needs.setup.outputs.full == 'true'", jobs['test'])
        self.assertIn("GOTOQUILL_TEST_PROFILE: ${{ github.event_name == 'pull_request' && 'pr' || 'all' }}", workflow)
        self.assertIn('npm run test:pr --prefix ../engine', jobs['ts-tests'])
        self.assertIn('run: npm run test:pr\n', jobs['ts-tests'])
        self.assertNotIn('run: npm test\n', jobs['ts-tests'])
        steps = {}
        for block in re.split(r'(?=^      - )', jobs['ts-tests'], flags=re.MULTILINE):
            if block.startswith('      - name: '):
                name = block.splitlines()[0].removeprefix('      - name: ')
                steps[name] = block
        large_steps = (
            'Large engine and Local facade tests',
            'Local-only guards and Node stdio parity',
            'AppBridge full 12-page flow against Node (not on pull requests)',
        )
        full_steps = (
            'Python-server stdio parity', 'AppBridge against Python',
            'Build and install wrapper in a fresh environment',
            'Wrapper unit tests and guarded parity', 'AppBridge against installed wrapper',
            'AppBridge full 12-page flow against installed wrapper (not on pull requests)',
        )
        for names, flag in ((large_steps, 'large'), (full_steps, 'full')):
            for name in names:
                with self.subTest(step=name):
                    self.assertEqual(re.findall(r'^        if: (.+)$', steps[name], re.MULTILINE),
                                     [f"needs.setup.outputs.{flag} == 'true'"])
        node = steps['Local-only guards and Node stdio parity']
        self.assertIn('pytest -x -q tests/test_local_only_guard.py\n', node)
        self.assertIn('tests/parity -k typescript\n', node)
        self.assertIn('GOTOQUILL_REQUIRE_BROWSER: "1"', node)
        self.assertIn("tests/parity -k 'not typescript'", steps['Python-server stdio parity'])
        self.assertNotIn('        if:', steps['AppBridge against Node'])
        smoke = steps['Representative Node stdio parity (medium)']
        self.assertIn("if: needs.setup.outputs.large != 'true'", smoke)
        for name in ('test_discovery', 'test_file_round_trip', 'test_lenient_arguments_and_cancel',
                     'test_unknown_id_has_recovery_guidance'):
            self.assertIn(name, smoke)
        self.assertIn("-k 'typescript and", smoke)
        aggregate = re.search(r'needs: \[([^\]]+)\]', jobs['ci-required']).group(1).split(', ')
        self.assertEqual(set(aggregate), set(jobs) - {'ci-required'})
        self.assertEqual(set(jobs) - {'setup', 'ci-required'},
                         set(expected_jobs(select([], full=True))))


class AggregateTests(unittest.TestCase):

    @staticmethod
    def needs(paths, full=False):
        outputs = select(paths, full=full)
        return {'setup': {'result': 'success', 'outputs': outputs}, **{job: {'result': 'success' if chosen else 'skipped'} for job, chosen in expected_jobs(outputs).items()}}

    def test_full_smoke_and_contract_job_policy(self):
        cases = [
            (['docs/guide.md'], False, False, False),
            (['gotoquill/notify.py'], False, True, False),
            (['README.md'], False, False, True),
            (['gotoquill/notify.py', 'README.md'], False, True, True),
            ([], True, False, False),
        ]
        for paths, full, smoke, contracts in cases:
            jobs = expected_jobs(select(paths, full=full))
            self.assertEqual(jobs['test'], full)
            self.assertEqual(jobs['python-wrapper-smoke'], smoke)
            self.assertEqual(jobs['contracts'], contracts)
        outputs = select(['uv.lock', 'packages/ts/package.json', '.github/workflows/ci.yml'],
                         light_dependabot=True)
        jobs = expected_jobs(outputs)
        expected = {'python-wrapper-smoke'}
        self.assertEqual({job for job, chosen in jobs.items() if chosen}, expected)

    def test_every_job_result_is_enforced_on_full_smoke_and_light_runs(self):
        for paths, full in (([], True), (['gotoquill/notify.py', 'README.md'], False),
                            (['docs/guide.md'], False)):
            good = self.needs(paths, full=full)
            verify(good)
            for job in good:
                for result in ('success', 'failure', 'cancelled', 'skipped'):
                    if result == good[job]['result']:
                        continue
                    bad = copy.deepcopy(good)
                    bad[job]['result'] = result
                    with self.subTest(job=job, result=result, full=full), self.assertRaises(ValueError):
                        verify(bad)
                bad = copy.deepcopy(good)
                del bad[job]
                with self.assertRaises(ValueError):
                    verify(bad)
            bad = copy.deepcopy(good)
            bad['unaccounted-job'] = {'result': 'success'}
            with self.assertRaises(ValueError):
                verify(bad)

    def test_invalid_matrix_and_inconsistent_selections_fail_closed(self):
        for full in (False, True):
            outputs = select([], full=full)
            for versions in ([], ['3.13'], ['3.10', '3.13'] if full else ['3.10', '3.11', '3.12', '3.13']):
                with self.assertRaises(ValueError):
                    expected_jobs({**outputs, 'python-versions': json.dumps(versions)})
            with self.assertRaises(ValueError):
                expected_jobs({**outputs, 'heavy': str(not full).lower()})
        with self.assertRaises(ValueError):
            expected_jobs({**select([], full=True), 'python': 'false'})

    def test_valid_docs_area_and_full_results(self):
        for paths, full in ((['docs/guide.md'], False), (['README.md'], False), (['gotoquill/core.py'], False), ([], True)):
            verify(self.needs(paths, full))

    def test_large_selection_and_full_size_outputs_fail_closed(self):
        for paths in (['packages/ts/README.md'], ['packages/ts/src/pdf.ts']):
            outputs = select(paths, large=True)
            jobs = expected_jobs(outputs)
            self.assertEqual(jobs['ts-tests'], paths[0].endswith('.ts'))
            self.assertFalse(jobs['test'])
            del outputs['large']
            with self.assertRaises(ValueError):
                expected_jobs(outputs)
        with self.assertRaises(ValueError):
            expected_jobs({**select([], full=True), 'large': 'false'})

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
