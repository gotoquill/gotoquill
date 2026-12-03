# Changelog

## [0.4.2] - 2026-12-03

- Local stdio signing can ask the host to open the signing page (URL elicitation) and waits up to 90 seconds for the result. Hosts that do not support it keep working with status polling.
- Add a LangGraph example where the signing request is created once and the graph waits for the human to sign, with resume support.
- Add a Claude Code hook recipe that wakes a waiting session when signing finishes. It follows the documented behavior but has not been tried in a live Claude Code session.

## [0.4.1] - 2026-11-30

- Auto-detect places the date on the signer's Date line in two-column documents such as the official sample NDA, instead of beside the signature in the other party's column.

## [0.4.0] - 2026-11-30

- Prepare the `gotoquill` npm package: `npx -y gotoquill mcp` after the first release,
  requiring Node 20+. Ship a standalone ESM bundle, executable launcher, Local
  signing assets, PDFium/WebP/MozJPEG WASM and generated dependency notices.
- Ship the same SHA-256-verified bundle in the Python wheel and sdist, retaining
  the full Python fallback. Default to TypeScript with Node 20+; otherwise emit
  one stderr notice and use Python. `GOTOQUILL_ENGINE=python|ts` overrides selection.
- Match Python OpenClaw confirmation exit 1, empty stderr and exact `--yes`
  guidance. Require Python, TS and installed-wrapper parity without expected failures.
- Prepare npm pack/publish dry runs, offline installation checks, Python build and
  strict twine checks. No registry publication is part of this preparation.
- Document Local client configurations, release gates and the remaining Node
  HTTP/OAuth/tunnel and binary fallback work.

## Unreleased

- Add the registry listing icon.

- Fix drawn-signature export after the signing pad closes. Capture before animation, validate visible PNG ink in the browser and Python, and preserve strokes on retry.
- Add true-offline signed PDF download and sharing from the original PDF, using a shared Python/browser stamp plan and vendored pdf-lib and pdf.js. Replace embedded page PNGs with browser rendering and zoom.
- Make a small `.gotoquill` receipt the primary return to chat, keep response codes as a hidden fallback, and record browser and authoritative Python PDF hashes without claiming byte identity.
- Add CLI `--list-spots` and `--spots first|last|all|1,3` for every delivery. Require a choice for multiple candidates and scope dates to selected signature roles.



- Show the full Local software notice in English and Hebrew before signing, and clarify in-chat data transport and local PDF stamping in both languages.

- Make the Local in-chat signing card the default in MCP Apps hosts, with immediate results and follow-up waiting. Keep encrypted-link defaults for other request_signature clients and browser-and-wait behavior for sign_pdf outside MCP Apps.
- Fix the Local MCP Apps handshake and resource metadata, version the card URI with a compatibility alias, and transport WebP previews in 48 KiB chunks. Add reference AppBridge browser coverage and network isolation checks in CI.


- Add MCP Registry publishing through GitHub Actions OIDC in the public repository, available manually and after PyPI releases, with version checks, schema validation and a verified publisher download.
- Clarify Local Apache 2.0 licensing. Include the CLA and trademark policy approved on 23 November 2026 (Asia/Jerusalem). CLA signing remains inactive.
- Document the public contribution process: issue templates for bugs, improvements, feature ideas and assistant support requests, GitHub Discussions for questions, and how accepted pull requests reach `main` through an export.

## Local 0.2.0

Historical Local release. Version 0.4.0 preparation does not modify 0.2.0 or 0.3.0.
