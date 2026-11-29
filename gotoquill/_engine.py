"""Dispatch supported Local CLI commands to the shipped, verified Node bundle."""
from __future__ import annotations

import hashlib
import hmac
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys

# The required Python, TypeScript and installed-wrapper parity gates protect
# this default. Unsupported commands and unavailable Node use Python.
DEFAULT_ENGINE = "ts"
TS_COMMANDS = frozenset({"mcp", "sign", "wait", "_watch", "status", "apply", "connect", "signature", "doctor"})
ASSETS = Path(__file__).resolve().parent / "_ts"


class EngineError(Exception):
    pass


def arguments(argv: list[str]) -> list[str]:
    if not isinstance(argv, (list, tuple)) or any(not isinstance(a, str) or "\0" in a for a in argv):
        raise EngineError("arguments must be strings without NUL characters")
    return list(argv)


def supports(args: list[str]) -> bool:
    command = args[0] if args else "mcp"
    if command not in TS_COMMANDS:
        return False
    # Remote modes continue to use the existing Python CLI, even with ts selected.
    if command == "mcp" and any(a.split("=", 1)[0] == "--http" for a in args[1:]):
        return False
    if command == "sign" and "--share-link" in args[1:]:
        return False
    # The existing Python help remains authoritative until TS implements help.
    return not any(a in ("-h", "--help") for a in args)


def find_node() -> str | None:
    candidate = os.environ.get("GOTOQUILL_NODE") or "node"
    found = shutil.which(candidate)
    if not found:
        return None
    executable = str(Path(found).resolve())
    try:
        version = subprocess.run([executable, "--version"], stdin=subprocess.DEVNULL,
                                 capture_output=True, text=True, timeout=5, check=False)
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return None
    match = re.fullmatch(r"v(\d+)\.\d+\.\d+(?:[-+][\w.-]+)?\s*", version.stdout)
    return executable if version.returncode == 0 and match and int(match[1]) >= 20 else None


def verified_bundle() -> Path:
    bundle = ASSETS / "gotoquill.bundle.mjs"
    try:
        expected = (ASSETS / "gotoquill.bundle.sha256").read_text(encoding="ascii").strip()
        actual = hashlib.sha256(bundle.read_bytes()).hexdigest()
    except (OSError, UnicodeError) as error:
        raise EngineError("shipped TypeScript assets are missing or unreadable; reinstall Gotoquill") from error
    if not re.fullmatch(r"[0-9a-f]{64}", expected) or not hmac.compare_digest(actual, expected):
        raise EngineError("TypeScript bundle SHA-256 mismatch; refusing to run; reinstall Gotoquill")
    return bundle.resolve()


def run_node(node: str, bundle: Path, args: list[str]) -> int:
    # Inherit all three standard streams directly. No shell, buffering or protocol proxy.
    child = None
    handlers = {}
    startup_signals = []

    def forward(signum, _frame):
        if child is None:
            startup_signals.append(signum)
            return
        if child.poll() is None:
            try:
                if os.name == "posix":
                    os.killpg(child.pid, signum)
                else:
                    child.send_signal(signum)
            except ProcessLookupError:
                pass

    try:
        for name in ("SIGINT", "SIGTERM", "SIGHUP"):
            signum = getattr(signal, name, None)
            if signum is not None:
                handlers[signum] = signal.signal(signum, forward)
        child = subprocess.Popen([node, str(bundle), *args], start_new_session=(os.name == "posix"))
        for signum in startup_signals:
            forward(signum, None)
        code = child.wait()
        return code if code >= 0 else 128 - code
    finally:
        for signum, handler in handlers.items():
            signal.signal(signum, handler)
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()


def dispatch(argv: list[str]) -> int | None:
    args = arguments(argv)
    selected = os.environ.get("GOTOQUILL_ENGINE", DEFAULT_ENGINE)
    if selected not in ("ts", "python"):
        raise EngineError("GOTOQUILL_ENGINE must be ts or python")
    if selected == "python" or not supports(args):
        return None
    node = find_node()
    if node is None:
        message = "Node 20+ was not found; install Node.js 20+ from https://nodejs.org or set GOTOQUILL_NODE."
        if os.environ.get("GOTOQUILL_ENGINE") == "ts":
            raise EngineError(message + " TypeScript was explicitly requested.")
        print("gotoquill: " + message + " Using the Python engine.", file=sys.stderr)
        return None
    try:
        return run_node(node, verified_bundle(), args)
    except OSError as error:
        raise EngineError("could not start the shipped TypeScript engine") from error
