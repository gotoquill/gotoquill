# Local stdio parity

Run from the checkout with `timeout 300 uv run pytest tests/parity -q`.
The default matrix starts the checkout Python interpreter with
`-m gotoquill mcp` (equivalent to `uv run gotoquill mcp`) and
`node packages/ts/dist/cli.js mcp`. Build TS with `npm run build` in
`packages/ts`; absent dist or Node produces an explicit skip.
`GOTOQUILL_SERVER_CMD` overrides the first matrix entry. It accepts a JSON
argument array or a shell-style argument string, without invoking a shell.
For example: `GOTOQUILL_SERVER_CMD='["uv","run","gotoquill","mcp"]'`.
Use `-k python` or `-k typescript` to select one entry. The owner CLI case
requires a command ending in `mcp` so it can replace that subcommand.

Every case uses the same assertions for both servers. Discovery compares the
live tools, input schemas, prompts, resources and resource templates with a
fresh Python stdio server, rather than comparing two copies of a snapshot.
Tests use isolated config/data directories, disable keychains and browser
opening, and use a loopback HTTP ciphertext mailbox. No production endpoint
or account is used. PDF and drawn-ink fixtures come from `tests/pdfmake.py`.
Synthetic consent receipts simulate the browser for disposable test PDFs.
The synthetic receipt cases do not demonstrate real human consent. Separate
Chrome cases exercise drawing and the consent controls on disposable PDFs.

Current coverage (104 cases, 52 per server): all 11 tool dispatch entries; exact
live names/input schemas and discovery lists; file receipts and compact codes;
replay and concurrent application rejection; both link creation tools with link
and link-file; AES-GCM/HMAC wire compatibility; lenient inputs; cancellation and
progress; parallel placeholder/unknown-ID recovery; independent completion
notifications despite a slow mailbox; return_to; three numeric date formats;
signed_by_line; page preview chunks; vault access denial; owner CLI status/delete;
notification read-only status, validation and wire HMAC; CLI spots, option errors and exact OpenClaw confirmation exit/guidance; and MCP Apps defaults and immediate card return.

Four Chrome cases exercise actual pointer drawing and consent against both
servers, including offline receipt and browser PDF downloads plus loopback page
completion. They skip clearly if Playwright or a Chrome/Chromium executable is
unavailable. The broader mobile, DPR, language and geometry matrices are separate.

Initial TS failures were fixed without expected-failure markers: resource-template
metadata, ANSI QR output exceeding the result cap, missing placeholder recovery
notes, a wait racing request creation, cancellation/progress and concurrent
response application. Further focused TS tests cover direct page completion hooks,
preview persistence and browser opener failure/auto-wait without an MCP watcher.

Every Node stdio session now loads `network-guard.cjs`, which rejects remote
DNS, socket, TLS and fetch destinations before I/O and writes a destination-only
check log. Teardown fails on any blocked attempt, even if the server swallowed
the error. Only loopback targets are permitted. The sealed link, card/page, file
and notification journeys all run under it. This is a test guard, not an OS
sandbox. Static source/asset checks and browser guards complement it.
Full CI requires built Node output and a browser. The public export retains
its separately maintained Local CI graph. `GOTOQUILL_TEST_CHROME` can select the installed browser executable.

Remaining ports and limits:

- Broader real-host/browser matrix, chunk edge cases, request isolation,
  cropped/rotated pages and optical-centering raster assertions. The existing
  `tests/e2e/mcp_apps_host` suite passed 8 tests per server in M2, including
  12-page and Hebrew rendering, sign/decline/expiry and its iframe network guard.
- The rest of public PR 10's mobile/DPR and download/geometry matrix; core desktop
  offline pointer capture and receipt/PDF downloads are covered here.
- Ink color and independent initials, malformed PNGs and tampered proofs, expiry
  and restart persistence, relay outage/error recovery and browser auto-wait parity.
- Full OpenClaw planning, stricter return_to/input coercion matrices and CLI help coverage.
- Vault crypto/keychain and PDF geometry unit tests remain in-process; no
  stdio owner vault read/save API exists. The CLI covers status/delete, with
  plaintext seeded fixtures and the real owner boundary denied over MCP.
- Python's installed MCP SDK currently interprets JSON-looking response_text
  as an object before string validation. Receipt files and compact codes
  are used for portable black-box coverage; raw JSON text needs follow-up.
- Exact response dictionary/prose equality and PDF byte equality are not claimed.
  Deliberate runtime differences and receipt audit extension-number limits are
  recorded in `packages/conformance/golden/DIVERGENCES.md`.

The wrapper defaults to TS with Node 20+. Main and full private CI runs exercise
these gates against Python, TS and the installed wrapper without an engine override. No expected
failure waives the OpenClaw confirmation gate.

Private PR CI selects five medium Node cases: discovery, file round trip with
path and compact receipts, lenient arguments/cancellation, and unknown-request
recovery. Discovery reads one Python schema snapshot for comparison. The full
matrix and wrapper parity are large, run on main and full events, and retain all
assertions. PR AppBridge runs only the direct Node quick profile; Python, wrapper
and full 12-page profiles run off PRs. See `docs/TEST-SIZES.md` for the private
size and path-selection policy.
