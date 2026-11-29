# Python PDF goldens

Python remains the behavior specification until the wrapper switch. Its source
and default behavior are unchanged. These fixtures are synthetic; names and ink
are test data. No human signing event is asserted by these tests.

The engine and Local API each test 18 PDFs and 14 stamping variants. They compare
inspection (including fields), ordered placements, page/kind/field identity,
placement method, and every original and stamped page. The pipeline raster checks
use detected coordinates, except the explicitly requested initials case. Cases
cover English, Hebrew RTL, party columns, form fields, a scanned-like blank PDF,
positive and negative date labels, protected ID areas, multiple pages and initials.
Variants cover proof lines, signer timezones, signed-by lines, automatic dates,
Latin and Hebrew typed-signature PNGs, typed initials, blue ink, numeric dates, indexed PNGs, grayscale alpha, opaque RGB and low alpha.
PNG pixels remain authoritative for color and pen thickness, as in Python.

## Regeneration

From the repository root, with the Python development dependencies, Node and
DejaVu Sans installed:

```sh
uv sync --extra dev
npm ci --prefix packages/engine
npm run build --prefix packages/engine
npm ci --prefix packages/ts
uv run python scripts/ts-goldens/generate_goldens.py
npm test --prefix packages/engine
npm test --prefix packages/ts
```

`generate_goldens.py` imports the real `gotoquill.placement` and `gotoquill.pdf`
modules and reuses `tests/pdfmake.py`. It discovers every PDF under
`packages/conformance/fixtures`, `tests`, and this directory's `fixtures`.
Generated fixture bytes are retained across regeneration because the PDF builder
includes timestamps. To change a fixture intentionally, remove only that fixture
before regenerating. Review the PDF and JSON changes together.

`python.json` contains placements with resolved rectangles, retained field names,
array order, placement information, inspection, fixed signing time, and raster
metadata. The `pixel_sha256` values identify reference pixels; they are not the
pass criterion. PNG references are RGB renders at width 700 from Python PDFium.

## Tolerances

Page count, spot count/order, kinds, field names, and method class must match
exactly. Each position and dimension must be within 1.5 PDF points. Rasters must
have identical dimensions. Normalized mean absolute RGB error must be at most
0.0001 over the whole page and 0.01 over the union of foreground pixels (either
image has a channel below 240). Pixels differing by more than 60 summed RGB levels
must occupy at most 0.0002 of the page. The foreground bound prevents white page
margins from hiding missing ink; a negative control removes the signature and must
fail. These limits allow minor PDFium build antialiasing differences while rejecting
missing signatures and visible displacement. The measured maximum foreground
error in this corpus is about 0.00113, comfortably below the 0.01 ceiling.

Use this optional diagnostic command to write actual PNGs and differences under
`/tmp`; it never rewrites Python expectations:

```sh
node --import ./packages/engine/node_modules/tsx/dist/loader.mjs scripts/ts-goldens/measure.mts
```

## Existing default contract

The same engine also preserves its pre-extraction defaults. Those are not the
Python contract. `engine-defaults.json` and `default-*.png` record both geometry
and raster behavior separately. Every discrepancy is described in
[DIVERGENCES.md](DIVERGENCES.md). Do not loosen Python tolerances to accept them.
Updating the default baseline is an explicit review action:

```sh
node --import ./packages/engine/node_modules/tsx/dist/loader.mjs scripts/ts-goldens/record-defaults.mts
```

Passing this finite corpus is evidence for the covered layouts, not proof of
universal PDF equivalence. The text scanner does not implement every PDF font,
transform, clipping, or content-stream construct. More complex layouts must gain
fixtures before a wrapper default switch. Server parity is outside this run.
See [renderer measurements](RENDERER.md).
