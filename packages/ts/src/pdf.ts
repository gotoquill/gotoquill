import { createHash } from "node:crypto";
import { inspectLocalPdf } from "@gotoquill/engine/pdf";
import { SignError } from "./errors.js";
import type { Placement } from "@gotoquill/engine/pdf";
export {
  stampLocalPdf as stampPdf,
  type Placement,
  type LocalStampOptions as StampOptions,
} from "@gotoquill/engine/pdf";
export {
  detectLocalPlacements as detectPlacements,
  detectLocalPlacementsWithMeta as detectPlacementsWithMeta,
  resolvePlacements,
  resolvePlacementsWithMeta,
} from "@gotoquill/engine/placement";
export type SignerCtx = NonNullable<
  import("@gotoquill/engine/pdf").LocalStampContext["signer"]
>;
export function sha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export async function inspectPdf(data: Uint8Array, maxPages = 60) {
  try {
    return await inspectLocalPdf(data, maxPages);
  } catch (error) {
    throw new SignError((error as Error).message);
  }
}

/** Default placement: bottom-right of last page (guess). */
export function defaultPlacements(
  pageCount: number,
  pageSizes: number[][],
): Placement[] {
  const last = Math.max(1, pageCount);
  const size = pageSizes[last - 1] || [612, 792];
  const w = 180;
  const h = 60;
  const x = Math.max(36, size[0] - w - 36);
  const y = Math.max(36, size[1] - h - 72); // from top
  return [{ kind: "signature", page: last, x, y, width: w, height: h }];
}

/** Tiny 1x1 white PNG as placeholder when page rasterization is unavailable. */
export function placeholderPngBase64(): string {
  // 1x1 white PNG
  const b = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  return b.toString("base64");
}

export { DATE_FORMATS, type DateFormat } from "@gotoquill/engine/dates";
export { localSigningDate as signingDate } from "@gotoquill/engine/pdf";
import UPNGModule from "@pdf-lib/upng";
const UPNG =
  (UPNGModule as unknown as { default: typeof UPNGModule }).default ||
  UPNGModule;
export function trimSignature(bytes: Uint8Array): Uint8Array {
  const decoded = UPNG.decode(Uint8Array.from(bytes).buffer);
  const rgba = new Uint8Array(UPNG.toRGBA8(decoded)[0]),
    w = decoded.width,
    h = decoded.height;
  let left = w,
    top = h,
    right = -1,
    bottom = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (rgba[(y * w + x) * 4 + 3]) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  if (right < left) throw new SignError("signature has no visible ink");
  const width = right - left + 1,
    height = bottom - top + 1,
    out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    out.set(
      rgba.subarray(
        ((top + y) * w + left) * 4,
        ((top + y) * w + left + width) * 4,
      ),
      y * width * 4,
    );
  return new Uint8Array(UPNG.encode([out.buffer], width, height, 0));
}
