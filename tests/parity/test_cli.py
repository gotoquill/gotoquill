"""Checkout CLIs select identical form fields and reject malformed options."""
import json
import re
import subprocess

import pytest
from pdfmake import Doc
from tests.parity.conftest import ROOT, PYTHON, isolated_env


@pytest.fixture
def two_roles(tmp_path):
    doc = Doc()
    page = doc.new_page()
    for name, y in [('Witness', 600), ('Client', 300)]:
        page.text_field(name + 'Signature', (60, y, 260, y + 40))
        page.text_field(name + 'Date', (350, y + 10, 470, y + 30))
    path = tmp_path / 'Dana agreement.pdf'
    path.write_bytes(doc.tobytes())
    return path


def run_cli(command, tmp_path, mailbox, *args):
    assert command[-1] == 'mcp'
    env = isolated_env(tmp_path, mailbox[0])
    if command == PYTHON:
        env["GOTOQUILL_ENGINE"] = "python"
    return subprocess.run([*command[:-1], *args], cwd=ROOT, env=env,
                          capture_output=True, text=True, timeout=20)


@pytest.mark.parametrize('spots, names', [('first', ['ClientSignature']), ('last', ['WitnessSignature']),
    ('all', ['ClientSignature', 'WitnessSignature']), ('1,2', ['ClientSignature', 'WitnessSignature'])])
def test_cli_spots(server_command, tmp_path, mailbox, two_roles, spots, names):
    html = tmp_path / 'Dana signing.html'
    result = run_cli(server_command, tmp_path, mailbox, 'sign', str(two_roles), '--file-mode',
                     '--spots', spots, '--html', str(html))
    assert result.returncode == 0, result.stderr
    data = json.loads(re.search(r'const D = (\{.*?\});\n', html.read_text()).group(1))
    assert [p['name'] for p in data['stamp_plan']['remove_widgets']] == names


def test_cli_list_spots(server_command, tmp_path, mailbox, two_roles):
    result = run_cli(server_command, tmp_path, mailbox, 'sign', str(two_roles), '--list-spots', '--file-mode')
    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == ['1. Page 1: unknown   ClientSignature', '2. Page 1: unknown   WitnessSignature']


@pytest.mark.parametrize('args', [[], ['--spots', '0'], ['--spots', '3'], ['--spots', '1,no'],
    ['--spots'], ['--unknown'], ['--date-format', 'wrong'], ['--expires', 'soon'], ['--timeout', 'later']])
def test_cli_rejects_options(server_command, tmp_path, mailbox, two_roles, args):
    result = run_cli(server_command, tmp_path, mailbox, 'sign', str(two_roles), '--file-mode', *args)
    assert result.returncode == 2
    assert result.stderr


def test_cli_openclaw_confirmation_gate(server_command, tmp_path, mailbox):
    home = tmp_path / 'home'
    config = home / '.openclaw/openclaw.json'
    config.parent.mkdir(parents=True)
    config.write_text('{}')
    env = isolated_env(tmp_path, mailbox[0])
    for key in ('OPENCLAW_CONFIG_PATH', 'OPENCLAW_STATE_DIR', 'OPENCLAW_HOME'):
        env.pop(key, None)
    env['HOME'] = str(home)
    if server_command == PYTHON:
        env['GOTOQUILL_ENGINE'] = 'python'
    result = subprocess.run([*server_command[:-1], 'connect', '--no-test'], cwd=ROOT,
                            env=env, capture_output=True, text=True, timeout=20)
    assert config.read_text() == '{}'
    assert result.returncode == 1
    assert result.stderr == ''
    assert json.loads(result.stdout)['openclaw']['next'] == (
        'Review the plan (token masked). Re-run with --yes (MCP: yes=true) to apply; a backup is made.')
