"""LOCAL ONLY. Read local signing status without copying tool output into logs."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

MAX_WAIT_SECONDS = 90
POLL_SECONDS = 3


def request_id(payload):
    data = payload.get("tool_response", {})
    if isinstance(data, str):
        data = json.loads(data)
    if not isinstance(data, dict):
        return None
    data = data.get("structuredContent") or data
    if "request_id" not in data and data.get("content"):
        data = next((json.loads(c["text"]) for c in data["content"] if c.get("type") == "text"), {})
    rid = data.get("request_id")
    return rid if isinstance(rid, str) and re.fullmatch(r"[A-Za-z0-9_]{1,80}|[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", rid) else None


def poll(rid, run=subprocess.run, sleep=time.sleep, now=time.monotonic):
    deadline = now() + MAX_WAIT_SECONDS
    while now() < deadline:
        try:
            response = run(["gotoquill", "status", rid], capture_output=True, text=True,
                           timeout=min(10, max(0.1, deadline - now())))
            data = json.loads(response.stdout)
        except (OSError, subprocess.TimeoutExpired, ValueError):
            return False
        # CLI exit code 2 means an error, so never forward it as a wake signal.
        if data.get("error"):
            return False
        if data.get("status") == "completed":
            return response.returncode == 0
        if data.get("status") != "pending":
            return False
        sleep(min(POLL_SECONDS, max(0, deadline - now())))
    return False


def main():
    try:
        payload = json.load(sys.stdin)
        if payload.get("tool_name") != "mcp__gotoquill__request_signature":
            return 0
        rid = request_id(payload)
        if not rid:
            return 0
        # One watcher per local request. The claim also survives repeated hook delivery.
        directory = Path.home() / ".cache" / "gotoquill" / "claude_wakes"
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        claim = directory / rid
        try:
            fd = os.open(claim, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            return 0
        os.close(fd)
        if poll(rid):
            print(f"Gotoquill reports completion for request_id {rid}. Call get_signature_status and continue with the signed PDF.", file=sys.stderr)
            return 2
        claim.unlink(missing_ok=True)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        pass  # Hook errors must never claim that a document was signed.
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
