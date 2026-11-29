# Gotoquill

Human-confirmed PDF signing for local MCP clients. Node.js 20 or later is required.
The package includes the server, PDF engine, signing pages and WASM renderers in
one bundle. No Python, native addon or runtime npm dependencies are required.

## Install

Available after the first npm release. These registry commands are release
instructions, not a claim that version 0.4.0 is already published:

```sh
npx -y gotoquill mcp
```

For a persistent executable, run `npm install -g gotoquill`, then `gotoquill mcp`.
Source is intended for [gotoquill/gotoquill](https://github.com/gotoquill/gotoquill).
Until release, use an authorized checkout:

```sh
npm ci --prefix packages/engine
npm run build --prefix packages/engine
npm ci --prefix packages/ts
npm run bundle --prefix packages/ts
node packages/ts/dist/gotoquill.mjs mcp
```

The alternative `uvx gotoquill mcp` requires Python 3.10+ and the PyPI release.
Version 0.4.0 ships the same bundle and **defaults to TypeScript with Node 20+**
(or `GOTOQUILL_NODE` pointing to it). Without Node 20+, the wrapper emits one
stderr notice and uses Python. `GOTOQUILL_ENGINE=python|ts` overrides selection.
Explicit TS selection fails clearly if Node is missing; it never downloads Node.

## MCP client configuration

The following examples require the first npm release. For an unpublished checkout,
use command `node` and arguments `["/absolute/path/to/dist/gotoquill.mjs", "mcp"]`.

Claude Desktop (`claude_desktop_config.json`) and Cursor (`.cursor/mcp.json`):

```json
{"mcpServers":{"gotoquill":{"command":"npx","args":["-y","gotoquill","mcp"]}}}
```

VS Code (`.vscode/mcp.json`):

```json
{"servers":{"gotoquill":{"type":"stdio","command":"npx","args":["-y","gotoquill","mcp"]}}}
```

Enable `chat.mcp.apps.enabled` in VS Code to use the signing card.

Goose:

```sh
goose session --with-extension "npx -y gotoquill mcp"
```

Codex CLI:

```sh
codex mcp add gotoquill -- npx -y gotoquill mcp
```

If a desktop application does not inherit PATH, use the absolute path to `npx`.

## Local processing and consent

The server runs on your machine for one local user. It has no accounts or
multi-user signing workflow. PDFs, rendering, keys and stamping stay local.
Signing still requires review, a signature and consent in the signing UI.
The MCP Apps card and page/file assets come from `gotoquill/static` and `web`;
`npm run build` copies them and `npm run check:assets` checks synchronization.
The shared PDF engine has no service dependencies. PDFium WASM is bundled locally.

Local processing does not mean every delivery is offline. Sealed links use the
configured ciphertext relay (the existing ntfy default is supported). Explicit
notification targets and user-supplied HTTPS `pdf_url` inputs can make network
requests. Page/card/file operation needs no hosted service. Privacy anchors are
ordinary links, never fetched by the server. Static source checks and a network
preload enforce these boundaries in tests. Every Node stdio parity session runs
with remote DNS and connections denied, using only a loopback fake relay.

| Shared behavior | Python | Node |
| --- | --- | --- |
| All 11 tool names and input schemas; prompts/resources | pass | pass |
| Sealed link and link-file receipt completion | pass | pass |
| File receipt and compact-code completion | pass | pass |
| Page/card preview, sign, decline and owner vault boundary | pass | pass |
| Wait progress, cancellation, concurrent receipt application | pass | pass |
| Dates, signed-by line, return links, lenient inputs | pass | pass |
| Notification status, validation and webhook HMAC | pass | pass |
| CLI spot selection, listing and invalid options | pass | pass |
| Reference AppBridge and drawn-signature browser journeys | pass | pass |

These are focused shared assertions, not a claim of full parity or identical PDF
bytes. See [parity coverage](https://github.com/gotoquill/gotoquill/blob/main/tests/parity/README.md) and
[deliberate differences](https://github.com/gotoquill/gotoquill/blob/main/packages/conformance/golden/DIVERGENCES.md).

```sh
npm test --prefix packages/engine
npm test --prefix packages/ts
uv run pytest tests/test_local_only_guard.py tests/parity -q
```

CLI commands include `mcp`, `sign PDF --spots first|last|all|1,2`, `status ID`,
`wait ID`, `apply ID RESPONSE`, `connect`, and `signature show|delete`.
Use `sign PDF --list-spots` to review candidates. File signing uses `--file-mode`;
`--link` and `--link-file` use the configured relay. The default page is loopback.

## Keychain adapter

The vault reads Python's Fernet format. Native lookup uses `security` on macOS and
`secret-tool` on Linux. Windows needs an adapter. Set `GOTOQUILL_KEYCHAIN_COMMAND`
to a single executable path (not a shell command). It receives `get` or `set`,
then the service name and username as separate arguments. `get` must write only
the URL-safe base64 key to stdout and exit zero. `set` reads the new key from stdin
and must exit zero only after storage succeeds. The timeout is three seconds.
Service lookup checks `gotoquill`, then the legacy `agent-sign`. Usernames are
`signature-vault-key` and `notify-targets-key`. Never log key input or output.

If no keychain is available, the existing Python-compatible fallback stores data
in a file with mode 0600. `GOTOQUILL_NO_KEYRING=1` explicitly selects that fallback.
Existing encrypted files still require their original key. Native platform
interoperability has not been verified; encrypted Python fixture compatibility
and owner CLI status/deletion are tested. Signing links cannot access vault images.

## Release status and remaining work

The bundle and integrity-checked Python wrapper are implemented. TypeScript is
the wrapper default with Node 20+. Required shared parity gates cover Python, TS
and the installed wrapper. OpenClaw confirmation matches exit 1, empty stderr
and exact `--yes` guidance in stdout JSON; the configuration stays unchanged.
HTTP MCP, OAuth and tunnels remain Python-only; the npm CLI rejects them.
Native keychain interoperability, complete OpenClaw planning, broader browser/PDF
matrices and a binary fallback remain future work.

## Liability and license

Apache-2.0. Provided as is, without warranties. Review the PDF and intended
signature placement yourself before consenting. This software does not provide
legal advice or guarantee the legal validity of a signature. See the repository
[disclaimer](https://github.com/gotoquill/gotoquill/blob/main/DISCLAIMER.md).
Bundled dependency licenses are in `THIRD_PARTY_NOTICES.md`.

**עברית:** התוכנה מסופקת כפי שהיא, ללא אחריות. בדקו בעצמכם את המסמך ואת
מיקום החתימה המיועד לפני מתן הסכמה. התוכנה אינה מספקת ייעוץ משפטי ואינה
מבטיחה את התוקף המשפטי של חתימה. ראו את כתב ויתור האחריות המקושר לעיל.
רישיון התוכנה הוא Apache-2.0; רישיונות התלויות המצורפות נמצאים בקובץ
`THIRD_PARTY_NOTICES.md`.
