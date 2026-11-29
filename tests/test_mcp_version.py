"""The Python fallback must identify the product release on the MCP wire."""
import json
import os
from pathlib import Path
import subprocess
import sys

from gotoquill import __version__


def test_stdio_initialize_reports_product_version(tmp_path):
    message = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {},
        "clientInfo": {"name": "Release version check", "version": "1"},
    }}
    result = subprocess.run(
        [sys.executable, "-m", "gotoquill", "mcp"],
        input=json.dumps(message) + "\n", capture_output=True, text=True,
        cwd=Path(__file__).resolve().parents[1], timeout=30, check=True,
        env={**os.environ, "HOME": str(tmp_path), "GOTOQUILL_ENGINE": "python",
             "GOTOQUILL_NO_KEYRING": "1", "GOTOQUILL_CONFIG_DIR": str(tmp_path / "config"),
             "GOTOQUILL_DATA_DIR": str(tmp_path / "data")},
    )
    replies = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    reply = next(message for message in replies if message.get("id") == 1)
    assert reply["result"]["serverInfo"] == {"name": "gotoquill", "version": __version__}
