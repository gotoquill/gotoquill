"""Wrapper selection, integrity, inherited streams and real signal behavior."""
import hashlib
import os
from pathlib import Path
import signal
import subprocess
import sys

import pytest

from gotoquill import _engine as engine


@pytest.fixture(autouse=True)
def clean_engine(monkeypatch):
    monkeypatch.delenv('GOTOQUILL_ENGINE', raising=False)
    monkeypatch.delenv('GOTOQUILL_NODE', raising=False)


@pytest.mark.parametrize('args', [[], ['mcp'], ['wait', 'request'], ['connect', '--status'],
    ['sign', 'Dana.pdf'], ['apply', 'request', 'receipt'], ['signature', 'show'], ['doctor'],
    ['_watch', 'request'], ['status', 'request']])
def test_supported_commands(args):
    assert engine.supports(args)


@pytest.mark.parametrize('args', [['mcp', '--http'], ['mcp', '--http=true'], ['tunnel'],
    ['oauth'], ['sign', 'Dana.pdf', '--share-link'], ['--help'], ['mcp', '--help']])
def test_python_only_commands(args, monkeypatch):
    monkeypatch.setenv('GOTOQUILL_ENGINE', 'ts')
    monkeypatch.setattr(engine, 'find_node', lambda: pytest.fail('must not probe Node'))
    assert engine.dispatch(args) is None


def test_explicit_python_never_probes_node(monkeypatch):
    monkeypatch.setenv('GOTOQUILL_ENGINE', 'python')
    monkeypatch.setattr(engine, 'find_node', lambda: pytest.fail('must not probe Node'))
    assert engine.dispatch(['mcp']) is None


def test_default_uses_ts_with_required_parity_gates(monkeypatch, tmp_path):
    assert engine.DEFAULT_ENGINE == 'ts'
    monkeypatch.setattr(engine, 'find_node', lambda: '/absolute/node')
    bundle = tmp_path / 'bundle.mjs'
    monkeypatch.setattr(engine, 'verified_bundle', lambda: bundle)
    def run(node, actual_bundle, args):
        assert (node, actual_bundle, args) == ('/absolute/node', bundle, ['wait', 'request'])
        return 6
    monkeypatch.setattr(engine, 'run_node', run)
    assert engine.dispatch(['wait', 'request']) == 6


def test_invalid_engine_and_arguments(monkeypatch):
    monkeypatch.setenv('GOTOQUILL_ENGINE', 'unsupported')
    with pytest.raises(engine.EngineError, match='must be ts or python'):
        engine.dispatch(['mcp'])
    for args in [['bad\0arg'], [42], 'mcp']:
        with pytest.raises(engine.EngineError, match='NUL'):
            engine.arguments(args)


@pytest.mark.parametrize('version, status, accepted', [('v20.0.0\n', 0, True),
    ('v24.2.1\n', 0, True), ('v19.9.0\n', 0, False), ('not Node', 0, False), ('v22.0.0', 1, False)])
def test_node_version_and_absolute_resolution(monkeypatch, tmp_path, version, status, accepted):
    node = tmp_path / 'node executable'
    node.touch()
    monkeypatch.setenv('GOTOQUILL_NODE', str(node))
    def which(value):
        assert value == str(node)
        return str(node)
    monkeypatch.setattr(engine.shutil, 'which', which)
    def run(command, **kwargs):
        assert command == [str(node.resolve()), '--version']
        assert kwargs['timeout'] == 5 and kwargs['stdin'] == subprocess.DEVNULL
        assert 'shell' not in kwargs
        return subprocess.CompletedProcess(command, status, version, '')
    monkeypatch.setattr(engine.subprocess, 'run', run)
    assert engine.find_node() == (str(node) if accepted else None)


def test_missing_and_unusable_node(monkeypatch):
    monkeypatch.setattr(engine.shutil, 'which', lambda _: None)
    assert engine.find_node() is None
    monkeypatch.setattr(engine.shutil, 'which', lambda _: '/missing/node')
    assert engine.find_node() is None


def test_missing_node_default_fallback_and_explicit_refusal(monkeypatch, capsys):
    monkeypatch.setattr(engine, 'find_node', lambda: None)
    assert engine.dispatch(['mcp']) is None
    message = capsys.readouterr().err
    assert message.count('\n') == 1 and 'Python engine' in message and 'https://nodejs.org' in message
    monkeypatch.setenv('GOTOQUILL_ENGINE', 'ts')
    with pytest.raises(engine.EngineError, match='explicitly requested'):
        engine.dispatch(['mcp'])


def test_integrity_refuses_missing_hash_and_tampering(monkeypatch, tmp_path):
    monkeypatch.setattr(engine, 'ASSETS', tmp_path)
    with pytest.raises(engine.EngineError, match='missing'):
        engine.verified_bundle()
    bundle = tmp_path / 'gotoquill.bundle.mjs'
    bundle.write_bytes(b'process.exit(0);')
    digest = tmp_path / 'gotoquill.bundle.sha256'
    digest.write_text(hashlib.sha256(bundle.read_bytes()).hexdigest() + '\n')
    assert engine.verified_bundle() == bundle
    bundle.write_bytes(b'process.exit(1);')
    with pytest.raises(engine.EngineError, match='SHA-256 mismatch'):
        engine.verified_bundle()
    digest.write_text('invalid')
    with pytest.raises(engine.EngineError, match='SHA-256 mismatch'):
        engine.verified_bundle()


def test_explicit_ts_dispatch_preserves_arguments(monkeypatch, tmp_path):
    monkeypatch.setenv('GOTOQUILL_ENGINE', 'ts')
    monkeypatch.setattr(engine, 'find_node', lambda: '/absolute/node')
    monkeypatch.setattr(engine, 'verified_bundle', lambda: tmp_path / 'bundle.mjs')
    args = ['sign', 'Dana agreement.pdf', '--message', '$(literal); not a shell']
    def run(node, bundle, actual):
        assert node == '/absolute/node' and bundle.is_absolute()
        assert actual == args and actual is not args
        return 6
    monkeypatch.setattr(engine, 'run_node', run)
    assert engine.dispatch(args) == 6


def launch_child(tmp_path, source):
    script = tmp_path / 'child.py'
    script.write_text(source)
    # Exercise the same process supervisor with Python as a deterministic child.
    command = [sys.executable, '-c',
        'from gotoquill._engine import run_node; from pathlib import Path; import sys; '
        'sys.exit(run_node(sys.executable, Path(sys.argv[1]), sys.argv[2:]))', str(script)]
    return command


def test_real_stdio_and_exit_passthrough(tmp_path):
    command = launch_child(tmp_path, 'import sys\nsys.stdout.buffer.write(sys.stdin.buffer.read())\n'
                           'sys.stderr.buffer.write(b"child stderr\\n")\nsys.exit(6)\n')
    result = subprocess.run(command, input=b'\x00\xff protocol\r\n', capture_output=True, timeout=10)
    assert result.returncode == 6
    assert result.stdout == b'\x00\xff protocol\r\n' and result.stderr == b'child stderr\n'


@pytest.mark.skipif(os.name != 'posix', reason='POSIX process group signal contract')
@pytest.mark.parametrize('signum', [getattr(signal, name) for name in ('SIGTERM', 'SIGINT', 'SIGHUP') if hasattr(signal, name)])
def test_real_signal_forwarding(tmp_path, signum):
    command = launch_child(tmp_path,
        'import signal,sys,time\nreceived = None\n'
        'def done(signum, frame):\n global received\n received = signum\n'
        'for s in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP): signal.signal(s, done)\n'
        'print("ready", flush=True)\nwhile received is None: time.sleep(0.01)\n'
        'print(received, flush=True)\nsys.exit(23)\n')
    child = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        import select
        assert select.select([child.stdout], [], [], 10)[0]
        assert child.stdout.readline() == 'ready\n'
        child.send_signal(signum)
        out, err = child.communicate(timeout=10)
        assert child.returncode == 23 and out == f'{signum}\n' and err == '', (out, err)
    finally:
        if child.poll() is None:
            child.kill()
            child.wait()


def test_real_signal_exit_status(tmp_path):
    if os.name != 'posix':
        pytest.skip('POSIX signal status')
    command = launch_child(tmp_path, 'import os,signal\nos.kill(os.getpid(), signal.SIGTERM)\n')
    assert subprocess.run(command, timeout=10).returncode == 143


def test_wrapper_asset_copy_is_deterministic_and_missing_input_fails(tmp_path):
    import runpy
    script = Path(__file__).resolve().parents[1] / 'scripts/build-wrapper-assets.py'
    namespace = runpy.run_path(str(script))
    namespace['main'].__globals__['ROOT'] = tmp_path
    with pytest.raises(SystemExit, match='Missing TypeScript bundle'):
        namespace['main']()
    (tmp_path / 'gotoquill').mkdir()
    dist = tmp_path / 'packages/ts/dist'
    dist.mkdir(parents=True)
    payload = b'console.log("local");\n'
    (dist / 'gotoquill.bundle.mjs').write_bytes(payload)
    namespace['main']()
    target = tmp_path / 'gotoquill/_ts'
    first = {p.name: p.read_bytes() for p in target.iterdir()}
    namespace['main']()
    assert first == {p.name: p.read_bytes() for p in target.iterdir()}
    assert first['gotoquill.bundle.mjs'] == payload
    assert first['gotoquill.bundle.sha256'].decode().strip() == hashlib.sha256(payload).hexdigest()


def test_release_build_hook_rejects_missing_and_corrupt_assets(tmp_path, monkeypatch):
    import runpy
    import types
    monkeypatch.setitem(sys.modules, 'hatchling.builders.hooks.plugin.interface',
                        types.SimpleNamespace(BuildHookInterface=object))
    script = Path(__file__).resolve().parents[1] / 'scripts/wrapper-build-hook.py'
    hook = runpy.run_path(str(script))['CustomBuildHook']()
    hook.root = str(tmp_path)
    hook.initialize('editable', {})
    with pytest.raises(RuntimeError, match='Missing wrapper assets'):
        hook.initialize('standard', {})
    assets = tmp_path / 'gotoquill/_ts'
    assets.mkdir(parents=True)
    data = b'console.log("local");\n'
    (assets / 'gotoquill.bundle.mjs').write_bytes(data)
    (assets / 'gotoquill.bundle.sha256').write_text(hashlib.sha256(data).hexdigest())
    hook.initialize('standard', {})
    (assets / 'gotoquill.bundle.mjs').write_bytes(b'changed')
    with pytest.raises(RuntimeError, match='SHA-256 mismatch'):
        hook.initialize('standard', {})
