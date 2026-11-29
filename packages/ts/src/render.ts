/** Headless PDFium rendering. All assets are loaded from the installed package. */
import { init, type WrappedPdfiumModule } from "@embedpdf/pdfium";
import UPNGModule from "@pdf-lib/upng";
import webpFactory from "@jsquash/webp/codec/enc/webp_enc.js";
import { defaultOptions as webpOptions } from "@jsquash/webp/meta.js";
import jpegEncode, { init as initJpeg } from "@jsquash/jpeg/encode.js";
import { wasmBytes } from "./wasm.js";
import { SignError } from "./errors.js";

const UPNG = (UPNGModule as unknown as { default: typeof UPNGModule }).default || UPNGModule;
let webp: ReturnType<typeof webpFactory> | undefined;
let jpeg: Promise<void> | undefined;
let instance: Promise<WrappedPdfiumModule> | undefined;
function pdfium(): Promise<WrappedPdfiumModule> {
  return (instance ??= wasmBytes("@embedpdf/pdfium/pdfium.wasm")
    .then((wasmBinary) =>
      init({ wasmBinary: new Uint8Array(wasmBinary).buffer }),
    )
    .then((api) => {
      api.PDFiumExt_Init();
      return api;
    })
    .catch((error) => {
      instance = undefined;
      throw error;
    }));
}

async function withDocument<T>(
  data: Uint8Array,
  fn: (api: WrappedPdfiumModule, doc: number) => T,
): Promise<T> {
  const api = await pdfium();
  const memory = api.pdfium.wasmExports;
  const ptr = memory.malloc(data.length);
  if (!ptr) throw new SignError("cannot allocate PDF memory");
  let doc = 0;
  try {
    api.pdfium.HEAPU8.set(data, ptr);
    doc = api.FPDF_LoadMemDocument(ptr, data.length, "");
    if (!doc) throw new SignError("cannot open PDF");
    return fn(api, doc);
  } finally {
    if (doc) api.FPDF_CloseDocument(doc);
    memory.free(ptr);
  }
}

export async function pageCount(data: Uint8Array): Promise<number> {
  return withDocument(data, (api, doc) => api.FPDF_GetPageCount(doc));
}

async function raster(data: Uint8Array, page: number, widthPx: number) {
  return withDocument(data, (api, doc) => {
    if (
      !Number.isInteger(page) ||
      page < 1 ||
      page > api.FPDF_GetPageCount(doc)
    )
      throw new SignError("page out of range");
    if (!Number.isFinite(widthPx)) throw new SignError("width must be finite");
    let handle = 0,
      bitmap = 0,
      formInfo = 0,
      form = 0;
    try {
      formInfo = api.PDFiumExt_OpenFormFillInfo();
      form = api.PDFiumExt_InitFormFillEnvironment(doc, formInfo);
      handle = api.FPDF_LoadPage(doc, page - 1);
      if (!handle) throw new SignError("cannot load page");
      if (form) api.FORM_OnAfterLoadPage(handle, form);
      const w = api.FPDF_GetPageWidth(handle),
        h = api.FPDF_GetPageHeight(handle);
      const zoom = Math.max(0.2, Math.min(3, widthPx / w));
      const width = Math.ceil(w * zoom),
        height = Math.ceil(h * zoom);
      // FPDFBitmap_BGRA. The reverse-byte-order flag makes the buffer RGBA.
      bitmap = api.FPDFBitmap_Create(width, height, 1);
      if (!bitmap) throw new SignError("cannot allocate page bitmap");
      api.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xffffffff);
      const flags = 0x10; // FPDF_REVERSE_BYTE_ORDER, same antialiasing defaults as Python.
      api.FPDF_RenderPageBitmap(bitmap, handle, 0, 0, width, height, 0, flags);
      if (form)
        api.FPDF_FFLDraw(form, bitmap, handle, 0, 0, width, height, 0, flags);
      const ptr = api.FPDFBitmap_GetBuffer(bitmap);
      const stride = api.FPDFBitmap_GetStride(bitmap);
      const pixels = Buffer.alloc(width * height * 4);
      for (let row = 0; row < height; row++)
        pixels.set(
          api.pdfium.HEAPU8.subarray(
            ptr + row * stride,
            ptr + row * stride + width * 4,
          ),
          row * width * 4,
        );
      return { pixels, width, height };
    } finally {
      if (bitmap) api.FPDFBitmap_Destroy(bitmap);
      if (handle) {
        if (form) api.FORM_OnBeforeClosePage(handle, form);
        api.FPDF_ClosePage(handle);
      }
      if (form) api.PDFiumExt_ExitFormFillEnvironment(form);
      if (formInfo) api.PDFiumExt_CloseFormFillInfo(formInfo);
    }
  });
}

export async function renderPagePng(
  data: Uint8Array,
  page: number,
  widthPx = 1000,
): Promise<Buffer> {
  const { pixels, width, height } = await raster(data, page, widthPx);
  return Buffer.from(UPNG.encode([new Uint8Array(pixels).buffer], width, height, 0));
}

/** Matches Local page delivery: RGB WebP at quality 85. JPEG is an explicit alternate. */
export async function renderPageImage(
  data: Uint8Array,
  page: number,
  widthPx = 1000,
  format: "webp" | "jpeg" = "webp",
): Promise<Buffer> {
  const { pixels, width, height } = await raster(data, page, widthPx);
  if (format === "jpeg") {
    jpeg ??= wasmBytes("@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm")
      .then(wasmBinary => initJpeg({ wasmBinary }));
    await jpeg;
    return Buffer.from(await jpegEncode({ data: new Uint8ClampedArray(pixels), width, height } as ImageData, { quality: 85 }));
  }
  webp ??= wasmBytes("@jsquash/webp/codec/enc/webp_enc.wasm")
    .then(wasmBinary => webpFactory({ wasmBinary, noInitialRun: true }));
  const encoder = await webp;
  const result = encoder.encode(pixels, width, height, { ...webpOptions, quality: 85 });
  if (!result) throw new SignError("WebP encoding failed");
  return Buffer.from(result);
}

export const PAGE_CHUNK_BYTES = 48 * 1024;
export function pageImageChunk(
  data: Uint8Array,
  page: number,
  offset = 0,
  length = PAGE_CHUNK_BYTES,
  mimeType = "image/webp",
) {
  if (
    !Number.isInteger(offset) ||
    !Number.isInteger(length) ||
    offset < 0 ||
    length <= 0
  )
    throw new SignError(
      "offset must be nonnegative and length must be positive",
    );
  if (offset > data.length)
    throw new SignError("offset is past the end of the page");
  const end = Math.min(
    data.length,
    offset + Math.min(length, PAGE_CHUNK_BYTES),
  );
  return {
    page,
    offset,
    mime_type: mimeType,
    byte_length: data.length,
    data: Buffer.from(data.subarray(offset, end)).toString("base64"),
    next_offset: end < data.length ? end : null,
  };
}
