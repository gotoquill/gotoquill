# Node renderer spike

Selected `@embedpdf/pdfium` 2.15.1 (MIT), loaded from the installed WASM file with
no network fetch. It uses the same PDFium family as Python's `pypdfium2`.
`sharp` 0.34.5 supplies PNG/WebP/JPEG encoding only. The
[upstream initialization contract](https://v2.embedpdf.com/docs/pdfium/getting-started)
requires initialization before document operations. All document, form, page,
bitmap and input allocations are released in `finally` blocks. The WASM instance
is reused. Render calls are synchronous inside that instance; encoding is async.

Measured in this Linux x86_64 workspace on 2026-11-29. Each backend ran in a fresh
process, rendering `english-contract.pdf` at 1000 pixels wide, reopening the PDF
and encoding PNG on every iteration. Cold time includes module loading. Warm
figures are 30 iterations, with no forced garbage collection. RSS is process
memory, including Node, WASM/native allocators and the TypeScript loader, not just
live bitmap memory. Figures are machine-specific and not service guarantees.

| Backend | Node | Cold ms | Median ms/page | p95 ms | Peak RSS MiB | RSS increase MiB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| PDFium 2.15.1 + sharp 0.34.5 | 24.22.1 | 156.8 | 10.32 | 12.31 | 226.1 | 151.1 |
| PDFium 2.15.1 + sharp 0.34.5 | 20.20.2 | 162.8 | 10.24 | 12.32 | 195.8 | 113.7 |
| pdfjs-dist 5.4.449 + canvas 0.1.81 | 24.22.1 | 1163.0 | 40.71 | 46.82 | 773.1 | 716.1 |

PDFium's npm unpacked package is 7,554,316 bytes (about 7.2 MiB). The selected
encoder adds about 17 MiB installed on this platform, including native image
libraries. pdfjs-dist 5.4.449 alone is 37,189,359 unpacked bytes (35.5 MiB), before
its native canvas package. Measured installed renderer-plus-encoder payloads were
25,240,907 bytes (24.1 MiB) for PDFium/sharp and 68,498,358 bytes (65.3 MiB) for
pdfjs-dist/canvas, including native packages selected on this platform. PDFium passed Node 20 rendering, zoom/range/chunk tests
and the Python pixel tolerance checks, and was faster in this spike, so the
fallback was not selected. The alternative's raster parity was not used as an
acceptance gate after PDFium passed.

The initial alternate-package probes exposed API changes in pdfjs-dist 6.5.438
and incompatible canvas versions (Path2D type mismatch, then a native crash).
The reported fallback measurement uses the compatible 5.4.449/0.1.81 pair.
No fallback dependency is included in either shipped package.

Reproduce with the checkout dependencies installed:

```sh
node --import ./packages/engine/node_modules/tsx/dist/loader.mjs scripts/ts-goldens/renderer-spike.mts pdfium
npm install --prefix /tmp/gq-render-spike pdfjs-dist@5.4.449 @napi-rs/canvas@0.1.81
node --import ./packages/engine/node_modules/tsx/dist/loader.mjs scripts/ts-goldens/renderer-spike.mts pdfjs /tmp/gq-render-spike
```

The locked WASM SHA-256 is
`5e4cd023c3dad4a895b3571ca573d3fc51bac6de48360d95283134385b954eaa`.
The npm lock includes tarball integrity. The distributable bundle and its asset
integrity contract belong to the later packaging run.

Page numbering is one-based. Zoom is `max(0.2, min(3, widthPx / pageWidth))`,
with ceiling pixel dimensions, matching Python. Original form appearances are
rendered. WebP uses RGB at quality 85, matching Local Python's format choice;
compressed bytes need not be identical across encoder builds. Chunk offsets and
lengths are bytes, capped at 49,152 before base64 encoding. JPEG is an explicit
alternate and does not change the WebP default.
