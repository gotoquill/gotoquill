"""Real stdio clients, isolated storage, and a loopback ciphertext mailbox."""
from __future__ import annotations

import json
import os
import shlex
import shutil
import sys
import threading
from contextlib import asynccontextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import anyio
import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pdfmake import Doc

ROOT = Path(__file__).resolve().parents[2]
PYTHON = [sys.executable, "-m", "gotoquill", "mcp"]


def isolated_env(directory, relay_url):
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(("GOTOQUILL_", "AGENT_SIGN_"))}
    env.update(GOTOQUILL_CONFIG_DIR=str(directory / "config"),
               GOTOQUILL_DATA_DIR=str(directory / "data"),
               GOTOQUILL_NO_KEYRING="1", GOTOQUILL_OPEN_BROWSER="0",
               GOTOQUILL_PAGE_AUTOWAIT="0", GOTOQUILL_PAGE_CHECK="0",
               GOTOQUILL_PAGE_URL=relay_url + "/sign/",
               GOTOQUILL_RELAY_URL=relay_url, GOTOQUILL_RELAY_TYPE="gotoquill")
    if "GOTOQUILL_ENGINE" in os.environ:
        env["GOTOQUILL_ENGINE"] = os.environ["GOTOQUILL_ENGINE"]
    return env


@asynccontextmanager
async def session_for(command, env, notifications=None, **client_options):
    # Every real Node parity journey, including browser/card/file/link, is guarded.
    guarded = Path(command[0]).name == "node" or command != PYTHON
    env = dict(env)
    if command == PYTHON:
        env["GOTOQUILL_ENGINE"] = "python"
    log = Path(env["GOTOQUILL_DATA_DIR"]).parent / "network.jsonl"
    if guarded:
        env = dict(env)
        env["NODE_OPTIONS"] = "--require=" + str(ROOT / "tests/parity/network-guard.cjs")
        env["GOTOQUILL_NETWORK_LOG"] = str(log)
    params = StdioServerParameters(command=command[0], args=command[1:], env=env, cwd=ROOT)
    async def record(message):
        if notifications is not None and hasattr(message, "model_dump"):
            notifications.append(message.model_dump(mode="json", by_alias=True))

    try:
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write, message_handler=record, **client_options) as session:
                await session.initialize()
                session.parity_notifications = notifications if notifications is not None else []
                yield session
    finally:
        if guarded:
            entries = [json.loads(line) for line in log.read_text().splitlines()]
            assert any(e["kind"] == "installed" for e in entries)
            assert all(e.get("allowed", True) for e in entries), entries
            assert not any("gotoquill.com" in e.get("host", "") for e in entries)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(params=["python", "typescript"])
def server_command(request):
    if request.param == "python":
        override = os.environ.get("GOTOQUILL_SERVER_CMD")
        return (json.loads(override) if override.lstrip().startswith("[") else shlex.split(override)) if override else PYTHON
    if not (ROOT / "packages/ts/dist/cli.js").exists():
        if os.environ.get("GOTOQUILL_REQUIRE_TS"):
            pytest.fail("Required TS dist is missing")
        pytest.skip("TS dist is not built; run npm run build in packages/ts first")
    if not shutil.which("node"):
        pytest.skip("Node is required for the TS stdio server")
    return ["node", "packages/ts/dist/cli.js", "mcp"]


@pytest.fixture
def mailbox():
    class Boxes(dict):
        stalled = set()
        entered = threading.Event()
        release = threading.Event()

    boxes = Boxes()
    boxes.notifications = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            boxes.notifications.append((self.headers, self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"ok":true}')

        def do_PUT(self):
            boxes[self.path] = self.rfile.read(int(self.headers["Content-Length"]))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"ok":true}')

        def do_HEAD(self):
            if self.path in boxes.stalled:
                boxes.entered.set()
                boxes.release.wait(timeout=10)
            self.send_response(200 if self.path in boxes else 404)
            self.end_headers()

        def do_GET(self):
            self.send_response(200 if self.path in boxes else 404)
            self.end_headers()
            self.wfile.write(boxes.get(self.path, b""))

    http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=http.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{http.server_port}", boxes
    boxes.release.set()
    http.shutdown()
    http.server_close()
    thread.join(timeout=2)


@pytest.fixture
async def server(server_command, tmp_path, mailbox):
    async with session_for(server_command, isolated_env(tmp_path, mailbox[0]), []) as session:
        yield session


@pytest.fixture(scope="session")
def python_contract(tmp_path_factory):
    async def read():
        env = isolated_env(tmp_path_factory.mktemp("python-contract"), "http://127.0.0.1:1")
        async with session_for(PYTHON, env) as s:
            return {
                "tools": {t.name: t.model_dump(by_alias=True)["inputSchema"] for t in (await s.list_tools()).tools},
                "prompts": (await s.list_prompts()).model_dump(mode="json", by_alias=True),
                "resources": (await s.list_resources()).model_dump(mode="json", by_alias=True),
                "templates": (await s.list_resource_templates()).model_dump(mode="json", by_alias=True),
            }
    return anyio.run(read)


@pytest.fixture
def contract_pdf(tmp_path):
    doc = Doc()
    page = doc.new_page()
    page.insert_text((40, 45), "Sample agreement for Dana Cohen")
    page.insert_text((40, 180), "Signature:")
    page.draw_line((115, 185), (315, 185))
    page.insert_text((350, 180), "Date:")
    page.draw_line((390, 185), (530, 185))
    path = tmp_path / "Dana agreement.pdf"
    path.write_bytes(doc.tobytes())
    return path


@pytest.fixture
async def ui_server(server_command, tmp_path, mailbox):
    import inspect
    if "extensions" not in inspect.signature(ClientSession).parameters:
        pytest.skip("This MCP SDK cannot advertise extensions through ClientSession")
    async with session_for(server_command, isolated_env(tmp_path, mailbox[0]), [],
                           extensions={"io.modelcontextprotocol/ui": {}}) as session:
        yield session
