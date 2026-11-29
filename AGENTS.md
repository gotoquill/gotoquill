# Working on Gotoquill Local

Gotoquill is an Apache 2.0 MCP server for human-confirmed PDF signing. Form filling is out of scope. A human must review and consent in the UI. Use the synthetic examples, never private documents or signing links in issues or commits.

The Python package and vault are in `gotoquill/`, browser assets in `web/`, self-hosted relays in `relay/`, adapters in `packages/` and `integrations/`, and examples in `examples/`. Cloud is a separate hosted service with a private implementation.

Use Python 3.10-3.13 and uv: `uv venv && . .venv/bin/activate && uv pip install -e '.[dev]'`. Select tests using the rule below. Render tests need poppler (`pdftoppm` on PATH); see [CONTRIBUTING](CONTRIBUTING.md#development) for setup on each OS. Keep tests offline using the fake relay fixture. See [CONTRIBUTING](CONTRIBUTING.md), [LICENSE](LICENSE), [NOTICE](NOTICE), [CLA](CLA.md) and [TRADEMARK](TRADEMARK.md). The CLA and trademark policy are approved. CLA signing is inactive; keep `CLA_ENABLED` off until separate owner approval.

Do not publish, deploy, submit, collect signatures, or change remotes without the owner's explicit authorization. Do not print credentials or pairing codes. The exporter preserves destination Git history and does not configure remotes. Preparing this tree is not permission to publish it.

## Local MCP Apps

`request_signature` and `sign_pdf` default to the in-chat card when the host advertises MCP Apps. Return immediately, then call `wait_for_signature` in the same turn. Otherwise `request_signature` uses the sealed link and `sign_pdf` keeps its browser page and wait. Explicit delivery values are honored. The self-contained card uses `ui://gotoquill/sign-v2.html`; the old URI remains readable. Keep remote domains out of stdio resource metadata. See `docs/LOCAL-MCP-APPS.md` and `tests/e2e/mcp_apps_host/`.

## Tests

1. Small isolated edits: run explicit affected tests on one interpreter/runtime while iterating. Ordinary prose-only docs need no application suite; packaged copy and policy contracts still do.
2. Shared PDF stamping, MCP tools, auth, encryption, dependencies, common fixtures, or uncertain impact: run the full affected area before opening the PR.
3. Risky or cross-area changes: run full repository validation before merge to main. Use `workflow_dispatch` if PR filters would skip needed jobs. Full release validation must pass before publication.
4. Wait only for required CI in repositories actually changed. Record what was run.
