# Shared PDF engine

Private ESM package `@gotoquill/engine`, licensed Apache-2.0. It is not published.
Runtime source depends only on `pdf-lib` and standard JavaScript web APIs.
Node rendering and codecs live in the sibling Local package.

`stampPdf` and `detectPlacementsWithMeta` retain their existing default contract.
`stampLocalPdf`, `inspectLocalPdf`, and `detectLocalPlacementsWithMeta` provide the
Python-compatible Local contract through the same engine. Detection dates are
opt-in with `{addDate: true}`. Explicit initials are supported; Python does not
auto-detect initials. Typed signatures are authoritative PNGs, including Hebrew.

From the repository root:

```sh
npm ci --prefix packages/engine
npm run build --prefix packages/engine
npm ci --prefix packages/ts
npm test --prefix packages/engine
```

The sibling package supplies PDFium and image decoding to the test harness only.
See [goldens](../conformance/golden/README.md) and the complete
[default-contract differences](../conformance/golden/DIVERGENCES.md).
