# Local TypeScript implementation

Run Local with `npx -y gotoquill mcp` using Node.js 20 or later.
As a secondary PyPI option, run `uvx gotoquill mcp` with Python 3.10+ and uv.

The required shared parity gates cover Python, TS and the installed wrapper.
OpenClaw confirmation matches Python: exit 1, empty stderr and exact `--yes`
guidance in stdout JSON, with configuration unchanged. No expected failure
waives this gate. The installed wheel is checked separately from the checkout.

Local is a single-user process on your machine. It has no accounts and no hosted
service dependency. PDFium rendering, signature capture, consent and stamping use
Local's existing assets and the shared PDF engine. Sealed links can use the
configured ciphertext relay. User-configured notifications and HTTPS PDF inputs
are the other explicit network paths. Page, in-chat card and offline file modes
are implemented. Static checks and guarded Node parity sessions deny unintended
network access; privacy links remain plain anchors.

| Coverage shared with Python | State |
| --- | --- |
| All 11 tools, exact input schemas, prompts and resources | passing shared assertions |
| Link, link-file and offline receipt completion | passing shared assertions |
| Card/page sign and decline, preview chunks, vault access denial | passing shared assertions |
| Wait progress, cancellation and concurrent receipt application | passing shared assertions |
| Dates, signed-by line, return links and lenient arguments | passing shared assertions |
| Notification validation, read-only status and wire HMAC | passing shared assertions |
| CLI spots and invalid options | passing shared assertions |
| AppBridge host, drawn offline and loopback browser signing | passing on both runtimes |

Run `uv run pytest tests/parity -q` after building both packages. The private
CI runs the full guarded Python/Node/wrapper matrix on main, release validation
and manual full runs. PRs use engine conformance once, five representative Node
stdio cases and the quick Node AppBridge profile. Python and installed-wrapper
AppBridge are large; Python changes retain their separate wrapper launch smoke.
Asset synchronization and type checks remain on relevant PRs. The public export
retains its separately maintained Local CI graph and excludes implementation
checkpoint notes.

See the [parity README](../../tests/parity/README.md) for test scope, browser
requirements and cases that remain in-process. The
[golden differences](../../packages/conformance/golden/DIVERGENCES.md) record
runtime-specific PDF audit fields and the remaining serialization limits.

HTTP MCP, OAuth and tunnel support remain unimplemented in Node; the wrapper
keeps those commands on the existing Python implementation. No destination or
request migration is provided. Remaining work includes a binary fallback, native
keychain interoperability, full OpenClaw planning, restart/chunk isolation and
wider browser/PDF geometry matrices.
The [keychain adapter contract](../../packages/ts/README.md#keychain-adapter)
documents the optional platform bridge and file-permission fallback.

## Distribution checks

`npm run bundle` embeds 15 Local assets plus PDFium, WebP and MozJPEG WASM.
The npm archive contains only the bundle, executable launcher, metadata, README,
Apache license and generated third-party notices. Runtime npm dependencies are
empty. Build tools, native test encoders and fixtures do not ship.

Run `npm publish --dry-run --provenance=false` only for preparation. Its
`prepublishOnly` runs the build, Node tests and Local boundary checks. Python
release builds run `scripts/build-wrapper-assets.py` before `uv build`, then
`twine check --strict`. Inspect all archives with
`scripts/check-release-artifacts.py` and smoke installed packages in isolation.
See [the release checklist](../../RELEASE-CHECKLIST.md) before any publication.

The existing website chooser flag `LOCAL_PUBLIC_INSTALL_AVAILABLE` continues to
control the legacy Python installation recipe. It is not an npm availability
flag. Its value and preview copy remain unchanged; the npm commands here are
explicitly conditional on the first release. A future website update needs
registry verification and separate publication authorization.
