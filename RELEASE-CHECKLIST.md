# Gotoquill 0.4.0 release gate

Preparation only. Shay must explicitly authorize each registry publication and
any source export, tag push, website change or registry submission. Do not infer
permission from `private` being absent in package.json. Do not change availability
flags or the wrapper default as part of publishing.

- [ ] Review the exact commit and archive SHA-256s. Use only reviewed Local source
  for public artifacts; exclude service code, private notices and operational data.
- [ ] Run engine/TS tests, all Python tests, Python/TS/installed-wrapper parity,
  wrapper AppBridge, Local guards, type checks, CI filter tests and actionlint.
  Review the scratch export and validate the installed wheel and offline npm tarball.
- [ ] Require all shared parity gates to pass without expected failures. The wrapper
  defaults to TS with Node 20+, otherwise Python with one stderr notice. Verify
  both `GOTOQUILL_ENGINE=python|ts` overrides and explicit TS refusal without Node.
- [ ] Complete manual Claude Desktop, Cursor, VS Code (`chat.mcp.apps.enabled`),
  Gemini CLI link, Hebrew PDF and card-height checks with actual human consent.
- [ ] Publish npm first after separate approval: verify the `gotoquill` name and
  account, run `npm login`, then `npm publish --access public` from `packages/ts`.
  The first successful publish claims the unscoped name. Complete interactive 2FA.
  Dry runs use `npm publish --dry-run --provenance=false` and need no login.
  Provenance requires a supported CI publisher and matching public repository;
  do not request provenance from the private checkout.
- [ ] Verify npm installation and stdio discovery before publishing PyPI 0.4.0.
  This is a new PyPI release; 0.2.0 and 0.3.0 remain untouched.
- [ ] Build from the reviewed Local export: `npm run bundle --prefix packages/ts`,
  `python scripts/build-wrapper-assets.py`, `uv build`, `twine check --strict dist/*`.
  Audit archives with `python scripts/check-release-artifacts.py dist/*`.
- [ ] With separate approval, use the reviewed public `v0.4.0` tag workflow or
  upload the exact inspected artifacts using twine. Both release workflows are
  tag-only, run full CI, build and check artifacts, then use PyPI OIDC through
  environment `pypi`. A PR does not publish. The exported workflow also publishes
  a GitHub Release and calls MCP Registry publishing, so authorization for those
  side effects is required. Actual Trusted Publisher registration is unverified.
- [ ] Verify `npx -y gotoquill mcp`, `uvx gotoquill mcp`, explicit TS wrapper mode,
  installed version metadata, tool discovery and an actual consented signing flow.
- [ ] Update install availability and site recipes only after registry verification
  and separate approval. The chooser serves the npm launcher for eligible hosts.
  Self-hosted Rakazo requires a preinstalled executable.

For a broken release, prefer `npm deprecate gotoquill@0.4.0 "Use the corrected release"`
and a replacement version. Unpublishing is restricted by registry policy and does
not allow reuse of 0.4.0. On PyPI, yank 0.4.0 with a reason and publish a new version;
do not delete or replace the older releases.

Sources: [npm 2FA](https://docs.npmjs.com/requiring-2fa-for-package-publishing-and-settings-modification/),
[npm provenance](https://docs.npmjs.com/generating-provenance-statements/),
[npm unpublish policy](https://docs.npmjs.com/policies/unpublish/),
[PyPI yanking](https://docs.pypi.org/project-management/yanking/).
