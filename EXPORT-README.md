# Reviewed Local source export

This tree comes from a closed, reviewed file allowlist at a pinned Git commit. The private exporter resolves `--ref` (default `main`) once and reads both the manifest and file bytes from that commit, including reviewed public overrides. Uncommitted source edits are not exported. The hosted implementation remains private.

The exporter supports `--dest` and `--dry-run`. It incrementally adds or updates allowlisted files, preserves destination Git history, and never initializes a repository, creates a commit, or configures a remote. For withdrawals, supply `--previous-ref` with the prior source commit. That allows deletion only of previously allowlisted files and checks existing bytes against that baseline. Record source commits in the private release ledger, not public history. Without a previous ref, unexpected files cause refusal. A dirty Git checkout, unexpected files (including ignored caches), symlinks, and unsafe paths also cause refusal. Only documented empty workspace mounts are exempt. Run with no concurrent destination writers. Per-file writes are atomic; a filesystem failure can leave a partial sync for review and recovery.

An empty directory is a valid first destination. An existing reviewed tree is updated in place. Review the dry-run list and diff before accepting each sync. Integrate public contributions into the authoritative source before exporting again. Keep any destination commits and remote setup as separate, explicitly authorized actions. Initial public history must be fresh and must not import private commits, tags, or branches.

After the first npm release, use `npx -y gotoquill mcp`. Until then follow the
checkout build in [README.md](README.md#install). Build the bundle and run
`python scripts/build-wrapper-assets.py` before installing the Python package.
`uvx gotoquill mcp` remains the Python package alternative after PyPI 0.4.0; TS
is the default with Node 20+, otherwise Python with one stderr notice.
`GOTOQUILL_ENGINE=python|ts` overrides selection; explicit TS requires Node 20+.
CI builds packages without uploading them on PRs. Release tag workflows have
publication side effects and require separate authorization. Build public wheels
and source archives only from this reviewed tree and inspect their contents.

The [CLA](CLA.md) and [trademark policy](TRADEMARK.md) are approved. See [Privacy](https://gotoquill.com/privacy/) for product privacy information. CLA signing remains inactive and `CLA_ENABLED` stays off until separate approval. Repository publication, package publication, deployment, and submissions each require their own owner authorization. Public source: [gotoquill/gotoquill](https://github.com/gotoquill/gotoquill). Product and support links use [gotoquill.com](https://gotoquill.com).
