"""Owner-only vault CLI boundary; no MCP method grants owner vault access."""
import base64
import json
import subprocess

from pdfmake import sig_png
from tests.parity.conftest import ROOT, PYTHON, isolated_env


def test_owner_vault_status_delete(server_command, tmp_path, mailbox):
    assert server_command[-1] == "mcp", "GOTOQUILL_SERVER_CMD must end in mcp for owner CLI coverage"
    command = server_command[:-1]
    env = isolated_env(tmp_path, mailbox[0])
    if server_command == PYTHON:
        env["GOTOQUILL_ENGINE"] = "python"
    config = tmp_path / "config"
    config.mkdir()
    path = config / "signatures.json"
    png = sig_png()
    path.write_text(json.dumps({"version": 1, "encrypted": False, "signatures": {
        "signature": {"png": base64.b64encode(png).decode(), "method": "drawn",
                      "signer_name": "Dana Cohen", "saved_at": "2026-11-29T00:00:00Z"}}}))
    path.chmod(0o600)

    def cli(*args):
        return subprocess.run([*command, "signature", *args], cwd=ROOT, env=env,
                              check=True, capture_output=True, text=True, timeout=30).stdout

    raw = cli("show")
    status = json.loads(raw)
    assert status["exists"] and status["permissions"] == "0o600"
    assert status["signatures"][0]["signer_name"] == "Dana Cohen"
    assert status["signatures"][0]["image_bytes"] == len(png)
    assert "iVBOR" not in raw and "data:image" not in raw
    cli("delete", "--name", "initials")
    assert path.exists()
    assert "signature" in cli("delete", "--name", "signature")
    assert not path.exists()
    cli("delete")
    assert json.loads(cli("show"))["signatures"] == []
