# LOCAL ONLY

This recipe is for Local Gotoquill on the same machine and account as Claude Code. It is not for Cloud. It polls the local CLI, which calls `get_signature_status`. It never uses a Cloud endpoint or a signing link.

Build and install the Local package using the repository instructions first. Ensure the `gotoquill` command is on the hook process PATH and uses the same configuration, data directory, and keyring access as the MCP server. The CLI `status` command returns JSON. Its exit code 2 means an error, so the watcher parses status and wakes only when status is `completed` and the CLI succeeds.

Copy this configuration into your project settings after reviewing it. Adjust the matcher and the script's tool name check if your MCP connection has another name.

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "mcp__gotoquill__request_signature",
        "hooks": [
          {
            "type": "command",
            "command": "python3 \"$CLAUDE_PROJECT_DIR/examples/claude-code-local/poll_signature.py\"",
            "asyncRewake": true,
            "timeout": 110
          }
        ]
      }
    ]
  }
}
```

The [watcher script](../examples/claude-code-local/poll_signature.py) reads the hook input, extracts only `request_id`, and invokes `gotoquill status` using an argument array. It checks every three seconds for at most 90 seconds. Completion writes a short instruction to stderr and exits 2. Decline, expiration, cancellation, errors, and timeout exit 0 without claiming success. Each CLI invocation has its own timeout. Signing still requires human consent in the signing page.

The watcher claims one local file per request to suppress duplicate hooks. Completed claims remain in `~/.cache/gotoquill/claude_wakes`. An interrupted watcher can leave a stale claim; remove only that request's claim after verifying no watcher is running. A failed wake after completion can also leave a claim. Use normal status polling to recover. This recipe does not install hooks automatically.

The [Claude Code hook reference](https://code.claude.com/docs/en/hooks) documents that `asyncRewake` runs in the background and exit code 2 wakes an idle session with the command output. It also documents a timeout for this mode. This behavior is documented, but an actual Claude Code wake with this recipe is unverified. Check that your installed Claude Code version supports this option and that your observed hook payload matches the tested shapes. A stopped session cannot be relied on to resume. Hook completion does not itself attach the PDF; Claude must retrieve status and continue.

The offline tests verify request extraction, bounded polling, exit behavior, and duplicate suppression. They do not launch Claude Code or sign a document:

```sh
uv run pytest examples/claude-code-local -q
```

The script keeps raw tool results, signing links, and command errors out of its output. Do not add full payload logging while diagnosing a host issue.
