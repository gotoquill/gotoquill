# Local MCP Apps and host defaults

## Installation and engine selection

After the first npm release, start Local with `npx -y gotoquill mcp` (Node 20+).
Until then use the [checkout build](../../packages/ts/README.md#install).
The PyPI 0.4.0 alternative, `uvx gotoquill mcp`, defaults to that same bundle
with Node 20+. Otherwise it uses Python with one stderr notice.
Set `GOTOQUILL_ENGINE=python|ts` to override selection.
Explicit TS selection never silently falls back or downloads a runtime.
Enable `chat.mcp.apps.enabled` in VS Code and verify host capability discovery.

Local selects delivery from the capabilities advertised by the connected host,
not its name. `io.modelcontextprotocol/ui` in `capabilities.extensions` or
`capabilities.experimental` enables the card. `delivery="unset"` is the MCP
default; an explicit delivery value is honored.

| Host capability | `request_signature` default | `sign_pdf` default |
| --- | --- | --- |
| MCP Apps advertised, no share link | In-chat card, immediate return | In-chat card, immediate return |
| No MCP Apps capability | Encrypted sealed link | Browser page and blocking wait |
| Explicit `delivery="link"` in any host | Encrypted sealed link | Encrypted sealed link |

For Claude Desktop, Cursor, VS Code Copilot and Goose, verify that the connected
version advertises the capability before expecting a card. Terminal clients and
other hosts without it receive the fallback above. Headless tests establish
reference protocol compatibility, not behavior in each installed desktop app.

After a card appears, tell the user to sign in the panel and call
`wait_for_signature` in the same turn, repeating while pending. Card requests
return immediately even if `wait_seconds` was supplied. The host needs the
completed tool result before it can render the signing document. Browser tabs
retain automatic waiting. CLI and direct Python API defaults are unchanged.

## Document transport

In the in-chat signing panel, page images, your name, signature and signing details pass through the MCP host. The PDF is stamped on the computer running Gotoquill Local. Choose an encrypted signing link to keep the document out of the host's signing panel.

**עברית:** <span lang="he" dir="rtl">בלוח החתימה בתוך הצ'אט, תמונות דפי המסמך, שמכם, חתימתכם ופרטי החתימה עוברים דרך מארח ה-MCP. החתימה מוטבעת בקובץ ה-PDF במחשב שמריץ את Gotoquill Local. בחרו בקישור חתימה מוצפן כדי להשאיר את המסמך מחוץ ללוח החתימה של המארח.</span>

If the PDF was already uploaded to the chat, selecting a link cannot remove that copy.
Choose explicit `delivery="link"` when you want the encrypted-link path.

The Local card contains its own scripts and styles and loads no remote scripts,
styles, fonts or images. Local renders WebP preview pages at 1000 pixels wide;
`ui_load_document` returns metadata and `ui_load_page` returns at most 48 KiB of
raw image bytes per chunk. The card reassembles Blob URLs. App-only results are
bounded below 120,000 characters. The browser page's PNG routes are unchanged.

Both signing tools point to `ui://gotoquill/sign-v2.html`. The old
`ui://gotoquill/sign.html` remains readable. Stdio metadata has no `ui.domain`
and no remote CSP domains. HTTP uses a connector URL hash only when the public
connector URL is known at server creation.

## Verification

The `tests/e2e/mcp_apps_host` Node test runs the actual Local stdio server with
AppBridge 2.0.4 in Chromium. Its sandbox allows scripts but no same-origin access
or modal dialogs. A strict CSP plus network interception rejects external
loads. Tests cover one-page and 12-page dense PDFs, Hebrew RTL, human-style mouse
input and consent, signed output, host notifications, decline, expiry, and the
old invalid `clientInfo` initialization shape.

```sh
uv sync --extra dev
npm ci --prefix tests/e2e/mcp_apps_host
cd tests/e2e/mcp_apps_host
npx playwright install --with-deps chromium
GOTOQUILL_SCREENSHOT_DIR=/tmp/gotoquill-mcp-apps npm test
```

The default Python executable is the checkout's `.venv/bin/python`. Set
`GOTOQUILL_TEST_PYTHON` to use another interpreter. Hebrew fixtures require
DejaVu Sans (`fonts-dejavu-core` on Debian/Ubuntu). CI installs the dependencies
and saves screenshots as an artifact. The test uses synthetic documents and an
isolated HOME, config and data directory.

Manual follow-up: connect Local in each target desktop app, check one-page and
12-page requests, review a Hebrew PDF, sign through the UI, and confirm the
assistant returns the signed file. Also confirm a client without MCP Apps gets
a sealed link. Real Claude Desktop cannot be verified by this headless harness.
