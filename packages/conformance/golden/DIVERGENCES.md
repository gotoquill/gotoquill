# Recorded contract differences

There are no Python-versus-Local failures in the committed corpus. The existing
engine defaults deliberately remain different. Local calls select the Python
compatibility options inside the shared detection and stamping pipeline. Changing
the defaults would change existing callers, so these are not silently corrected.

1. **Rule geometry:** default signature boxes are 48 points high; Python's tested
   one-point rules produce 44.5. Default dates use 22-point boxes and up to 200-point
   widths; Python uses 14 and up to 160. This affects English, Hebrew and multi-page
   fixtures, as well as the positive inline date fixtures.
2. **Dates without a usable label:** the default adds a date beside the signature;
   Python only fills detected date targets when requested. The five distant/negative
   date-label fixtures and ID fixture demonstrate this difference.
3. **No-label fallback:** the default uses a 220 by 56 box at 55 percent page height
   plus a date. Python uses a 180 by 60 box, 72 points from the bottom and right.
   Both use the last page. See `hello` and `scanned-like`.
4. **Party selection:** the default requires a party when two columns are ambiguous;
   Python detects both signature spots. See `two-column`. This behavior is retained
   because the existing party-selection contract requires ambiguity to remain explicit.
5. **Initials detection:** the default detects an initials label; Python requires
   explicit initials placements and otherwise uses the signature fallback.
6. **Left-side LTR targets:** the default only accepts a left-side inline rule for
   RTL labels. Python also accepts it for LTR. The ID fixture shows this geometry
   difference; Local also applies the Python rule to ID-area protection.
7. **Stamp appearance and audit:** the default trims near-white pixels, ignores alpha
   below 8 and adds a two-pixel border. Python trims only zero-alpha margins.
   The default adds a bottom-page audit line whenever a signer name is supplied;
   Python adds signed-by/proof lines only when requested, near the placement.
   Thus default rasters differ on every stamped fixture. Local preserves Python
   trimming, date formatting, timezone and line options. Direct default typed text
   is also supported; Python's signature UI supplies typed text as PNG pixels.
8. **Metadata:** the default reports party notes; Local supplies Python's method
   class and guess flag. Full Python prose notes and detected-spot counters are not
   yet API-compatible and are not claimed by this engine-level test.

The files below contain both outputs: Python arrays and method classes are in
`python.json`; default arrays, party metadata and default raster filenames are in
`engine-defaults.json`. Python `*-stamped-*.png` and default `default-*.png` are
committed independently. Every default row is checked as a regression snapshot,
not counted as passing Python placement parity.

| Fixture | Python spots | Local spots | Default spots | Python method | Local parity |
| --- | ---: | ---: | ---: | --- | --- |
| date-candidate-update | 1 | 1 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-date | 1 | 1 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-dated | 1 | 1 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-datum | 1 | 1 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-fecha | 1 | 1 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-inline-date | 2 | 2 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-inline-dated | 2 | 2 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-inline-datum | 2 | 2 | 2 | form field | pass, 1.5 pt + raster bounds |
| date-inline-fecha | 2 | 2 | 2 | form field | pass, 1.5 pt + raster bounds |
| english-contract | 2 | 2 | 2 | label | pass, 1.5 pt + raster bounds |
| form-fields | 2 | 2 | 2 | form field | pass, 1.5 pt + raster bounds |
| hebrew-rtl | 2 | 2 | 2 | label | pass, 1.5 pt + raster bounds |
| id-protection | 1 | 1 | 2 | label | pass, 1.5 pt + raster bounds |
| initials | 1 | 1 | 1 | guess | pass, 1.5 pt + raster bounds |
| multi-page | 4 | 4 | 4 | label | pass, 1.5 pt + raster bounds |
| scanned-like | 1 | 1 | 2 | guess | pass, 1.5 pt + raster bounds |
| two-column | 2 | 2 | 0 | label | pass, 1.5 pt + raster bounds |
| hello | 1 | 1 | 2 | guess | pass, 1.5 pt + raster bounds |

All 14 stamping variants pass the same raster limits through both the engine and
Local API. The default snapshots cover its distinct contract without changing it.

Before-extraction verification: the original engine at the recorded base revision
was run independently on the same 18 inputs. Its default placements matched the
JSON snapshots exactly, and all 20 stamped page rasters matched the new defaults
within the stated raster tolerances.

Run B public-port coverage adds logical Hebrew labels, signer-first spot order,
selected-role dates, numeric signer calendar overrides and a combined signed-by /
proof-line fixture. These are Local behavior, selected through the existing
compatibility API. Default engine snapshots remain unchanged. The browser offline
stamper now centers dates using Python's visible glyph metrics, and both stampers
reserve the complete optional signed-by line before its proof line.

## Local stdio M2 (2026-11-29)

The black-box corpus is `tests/parity`, separate from the engine raster corpus.
M5 selects TypeScript by default with Node 20+, with Python fallback otherwise. Shared assertions cover the behavior
listed in `tests/parity/README.md`; they do not assert identical PDF bytes,
whole result dictionaries, prose guidance or all error messages.

- TS audits now name the authoritative runtime hash `node_pdf_sha256`, with a
  Node-specific `pdf_comparison` explanation. Python uses `python_pdf_sha256`.
  Keeping a Python-named hash for a Node-generated PDF would be misleading.
  Both expose `signed_sha256` and the optional `browser_pdf_sha256`; those are
  the portable audit fields. Neither runtime claims browser PDFs are identical.
- TS bounds browser auto-wait and `sign_pdf` page waits to 120 seconds, following
  the Local port's wait bound. Python's explicit `sign_pdf` wait can reach 600
  seconds. Explicit `wait_for_signature` supports 600 seconds in both.
- TS keeps private output permissions (0600) for signed PDFs and audits. Python
  offline output currently follows the process umask. This privacy protection
  is retained rather than weakening Node to match it.
- TS still rejects optional `share_link` tunnels and remote HTTP/OAuth CLI modes.
  They are outside the fully local Node milestone; no fallback is introduced.

Receipt audit hashes now match Python's sorted, ASCII-escaped JSON layout for
ordinary receipt fields, including non-ASCII user-agent text. Arbitrary numeric
extensions can still differ: Node loses the distinction between JSON `1.0` and
`1`, while Python retains it in this audit serialization. Supplementary Unicode
object-key ordering also remains unverified. These are remaining audit parity
limits, not changes to the HMAC proof format.

## Local M3 input boundary

Node rejects IPv4-mapped IPv6 literals and IPv6 addresses outside 2000::/3 even
where some Python `ipaddress` versions classify them as global. This conservative
restriction is retained. Reserved 2001::/23 ranges (with explicit public
exceptions), documentation space including 3fff::/20, mixed public/private DNS
answers and redirect destinations are covered by focused Node tests. Python
versions have different special-purpose address tables; full classifier equality
across all supported Python versions is not claimed.
