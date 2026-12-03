import io
import json
from types import SimpleNamespace

import pytest
import poll_signature as hook


@pytest.mark.parametrize("response", [
    {"request_id": "dana_request"},
    {"structuredContent": {"request_id": "dana_request"}},
    {"content": [{"type": "text", "text": '{"request_id":"dana_request"}'}]},
    '{"request_id":"dana_request"}',
])
def test_extracts_only_request_id(response):
    assert hook.request_id({"tool_response": response}) == "dana_request"


@pytest.mark.parametrize("rid", ["../../private", "$(echo private)", "http://localhost", "", None])
def test_rejects_unsafe_id(rid):
    assert hook.request_id({"tool_response": {"request_id": rid}}) is None


@pytest.mark.parametrize("status,code,expected", [("completed", 0, True), ("completed", 2, False),
    ("declined", 3, False), ("expired", 4, False), ("cancelled", 5, False)])
def test_only_confirmed_completion_wakes(status, code, expected):
    calls = []
    def run(args, **kwargs):
        calls.append(args)
        return SimpleNamespace(stdout=json.dumps({"status": status}), returncode=code)
    assert hook.poll("dana_request", run=run) is expected
    assert calls == [["gotoquill", "status", "dana_request"]]


def test_pending_is_bounded():
    clock = [0]
    def sleep(seconds): clock[0] += seconds
    def run(*args, **kwargs): return SimpleNamespace(stdout='{"status":"pending"}', returncode=6)
    assert not hook.poll("dana_request", run=run, sleep=sleep, now=lambda: clock[0])
    assert clock[0] == hook.MAX_WAIT_SECONDS


def test_duplicate_hook_wakes_once(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(hook.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(hook, "poll", lambda rid: True)
    payload = json.dumps({"tool_name": "mcp__gotoquill__request_signature", "tool_response": {"request_id": "dana_request"}})
    for expected in [2, 0]:
        monkeypatch.setattr(hook.sys, "stdin", io.StringIO(payload))
        assert hook.main() == expected
    output = capsys.readouterr()
    assert output.out == "" and output.err.count("Gotoquill reports completion") == 1


def test_tool_error_does_not_wake_or_echo():
    def run(*args, **kwargs): return SimpleNamespace(stdout='{"error":"private fixture detail"}', returncode=2)
    assert not hook.poll("dana_request", run=run)
