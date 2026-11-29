import { PngEmbedder, PDFContext, PDFRawStream, PDFName, decodePDFRawStream } from 'pdf-lib';
import { PEN_THICKNESS, type PenThickness } from './appearance.js';
/** Minimal uncompressed RGB PNG encoder (solid white) for placeholder page previews. */
function crcTable(): Uint32Array {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
}
const CRC = crcTable();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(8 + len + 4);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, len);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crcBuf = out.subarray(4, 8 + len);
  dv.setUint32(8 + len, crc32(crcBuf));
  return out;
}

/** Adler-32 for zlib. */
function adler32(data: Uint8Array): number {
  let a = 1,
    b = 0;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Store-only zlib (no compression) wrapping raw deflate stored blocks. */
function zlibStore(raw: Uint8Array): Uint8Array {
  const blocks: Uint8Array[] = [];
  let offset = 0;
  while (offset < raw.length) {
    const n = Math.min(65535, raw.length - offset);
    const final = offset + n >= raw.length ? 1 : 0;
    const block = new Uint8Array(5 + n);
    block[0] = final;
    block[1] = n & 0xff;
    block[2] = (n >> 8) & 0xff;
    block[3] = (~n) & 0xff;
    block[4] = ((~n) >> 8) & 0xff;
    block.set(raw.subarray(offset, offset + n), 5);
    blocks.push(block);
    offset += n;
  }
  const bodyLen = blocks.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(2 + bodyLen + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let p = 2;
  for (const b of blocks) {
    out.set(b, p);
    p += b.length;
  }
  const dv = new DataView(out.buffer);
  dv.setUint32(p, adler32(raw));
  return out;
}

/** White RGB PNG; width/height capped for payload size. */
export function whitePng(width: number, height: number): Uint8Array {
  const w = Math.max(1, Math.min(Math.round(width), 800));
  const h = Math.max(1, Math.min(Math.round(height), 1100));
  // scale down if huge
  let rw = w,
    rh = h;
  const maxPixels = 400_000;
  if (rw * rh > maxPixels) {
    const s = Math.sqrt(maxPixels / (rw * rh));
    rw = Math.max(1, Math.floor(rw * s));
    rh = Math.max(1, Math.floor(rh * s));
  }
  const stride = rw * 3 + 1;
  const raw = new Uint8Array(stride * rh);
  for (let y = 0; y < rh; y++) {
    const row = y * stride;
    raw[row] = 0; // filter None
    raw.fill(255, row + 1, row + stride);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, rw);
  dv.setUint32(4, rh);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", zlibStore(raw)), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function uint8ToB64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}

export function b64ToUint8(b64: string): Uint8Array {
  let s = (b64 || "").trim();
  if (s.includes(",") && s.toLowerCase().startsWith("data:")) s = s.slice(s.indexOf(",") + 1);
  s = s.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = (4 - (s.length % 4)) % 4;
  if (pad) s += "=".repeat(pad);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Bound actual output, not zlib's internal allocation capacity. workerd's
 * inflateSync can reject valid output at maxOutputLength while growing buffers.
 * Consume incrementally so a small IHDR cannot hide a decompression bomb. */
async function inflateZlib(data: Uint8Array, max: number): Promise<Uint8Array> {
  const reader = new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const out = new Uint8Array(max);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > max - size) throw new Error('PNG expanded data exceeds limit');
      out.set(value, size);
      size += value.length;
    }
    if (size !== max) throw new Error('Invalid PNG data length');
    return out;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Diagnostic metadata only: never include image/chunk contents or arbitrary
 * exception messages (which may contain input). Bound malformed chunk walks. */
function logPngRejection(png: Uint8Array, stage: string, error: unknown): void {
  const known = /^(Invalid or oversized PNG|Truncated PNG chunk|Too many PNG chunks|Invalid or animated PNG|Invalid PNG header|Invalid PNG compression\/filter|Oversized PNG|Invalid PNG format|Missing PNG data|Invalid PNG palette|Invalid PNG transparency|Invalid PNG data length|Invalid PNG filter|PNG expanded data exceeds limit|Memory limit exceeded)$/;
  const reason = error instanceof Error && known.test(error.message) ? error.message : `${stage}_failed`;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const ihdr = png.length >= 33 && String.fromCharCode(...png.subarray(12, 16)) === 'IHDR'
    ? { width: dv.getUint32(16), height: dv.getUint32(20), bitDepth: png[24], colorType: png[25], interlace: png[28] } : null;
  const chunks: { type: string; length: number }[] = [];
  let offset = 8;
  for (; offset + 8 <= png.length && chunks.length < 32;) {
    const length = dv.getUint32(offset);
    const type = String.fromCharCode(...png.subarray(offset + 4, offset + 8));
    chunks.push({ type: /^[A-Za-z]{4}$/.test(type) ? type : 'invalid', length });
    offset += 12 + length;
    if (type === 'IEND') break;
  }
  console.warn('png_rejected', { reason, stage, byteLength: png.length, ihdr, chunks, chunksTruncated: offset < png.length });
}

function readChunks(png: Uint8Array): { type: string; data: Uint8Array }[] {
  const out: { type: string; data: Uint8Array }[] = [];
  let i = 8;
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  while (i + 8 <= png.length) {
    const len = dv.getUint32(i);
    const type = String.fromCharCode(png[i + 4]!, png[i + 5]!, png[i + 6]!, png[i + 7]!);
    if (i + 12 + len > png.length) throw new Error('Truncated PNG chunk');
    const data = png.subarray(i + 8, i + 8 + len);
    if (out.length >= 1024) throw new Error('Too many PNG chunks');
    out.push({ type, data });
    i += 12 + len;
    if (type === "IEND") break;
  }
  return out;
}

async function deflateZlib(raw: Uint8Array): Promise<Uint8Array> {
  try {
    const cs = new CompressionStream("deflate");
    const stream = new Blob([new Uint8Array(raw)]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return zlibStore(raw);
  }
}

async function encodeRgbaPng(w: number, h: number, rgba: Uint8Array): Promise<Uint8Array> {
  const stride = w * 4 + 1;
  const raw = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const row = y * stride;
    raw[row] = 0;
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), row + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const idat = await deflateZlib(raw);
  const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Trim near-white / transparent margins from a PNG signature image.
 * Trims 8-bit RGB/RGBA directly; validates other standard PNG formats before
 * pdf-lib decodes them. Rejects malformed input and bounds expanded pixels.
 */
export async function trimPngWhitespace(png: Uint8Array, threshold = 245, alphaOnly = false): Promise<Uint8Array> {
  let stage = 'header';
  try {
    if (!png || png.length < 33 || png.length > 2 * 1024 * 1024 || png[0] !== 0x89) throw new Error('Invalid or oversized PNG');
    const chunks = readChunks(png);
    if (![137,80,78,71,13,10,26,10].every((v,i)=>png[i]===v) || chunks[0]?.type !== 'IHDR' ||
        chunks.filter(c=>c.type==='IHDR').length !== 1 || chunks.at(-1)?.type !== 'IEND' ||
        chunks.some(c=>['acTL','fcTL','fdAT'].includes(c.type))) throw new Error('Invalid or animated PNG');
    const ihdr = chunks.find((c) => c.type === "IHDR");
    if (!ihdr || ihdr.data.length !== 13) throw new Error('Invalid PNG header');
    const dv = new DataView(ihdr.data.buffer, ihdr.data.byteOffset, ihdr.data.byteLength);
    const w = dv.getUint32(0);
    const h = dv.getUint32(4);
    if (ihdr.data[10] !== 0 || ihdr.data[11] !== 0) throw new Error('Invalid PNG compression/filter');
    const bitDepth = ihdr.data[8];
    const colorType = ihdr.data[9];
    const interlace = ihdr.data[12];
    if (w < 1 || h < 1 || w > 4096 || h > 4096 || w * h > 4_000_000 || ![0,1].includes(interlace)) throw new Error('Oversized PNG');
    const channels = ({0:1,2:3,3:1,4:2,6:4} as Record<number,number>)[colorType];
    const depths = colorType === 0 ? [1,2,4,8,16] : colorType === 3 ? [1,2,4,8] : [8,16];
    if (!channels || !depths.includes(bitDepth)) throw new Error('Invalid PNG format');
    const passes = interlace ? [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]] : [[0,0,1,1]];
    let expanded = 0;
    for (const [x,y,dx,dy] of passes) {
      const pw = Math.max(0, Math.ceil((w-x)/dx)), ph = Math.max(0, Math.ceil((h-y)/dy));
      if (pw && ph) expanded += (1 + Math.ceil(pw * channels * bitDepth / 8)) * ph;
    }
    const bpp = colorType === 6 ? 4 : 3;
    const idatParts = chunks.filter((c) => c.type === "IDAT");
    if (!idatParts.length) throw new Error('Missing PNG data');
    const idatLen = idatParts.reduce((s, c) => s + c.data.length, 0);
    const idat = new Uint8Array(idatLen);
    let off = 0;
    for (const c of idatParts) {
      idat.set(c.data, off);
      off += c.data.length;
    }
    // Strip ancillary chunks before pdf-lib, whose metadata/APNG decoders are
    // outside our bounded pixel decoder. Preserve only the palette/transparency.
    const palette = chunks.find(c=>c.type==='PLTE');
    if (colorType === 3 && (!palette || !palette.data.length || palette.data.length > 768 || palette.data.length % 3)) throw new Error('Invalid PNG palette');
    const transparency = chunks.find(c=>c.type==='tRNS');
    if (transparency && ((colorType === 3 && transparency.data.length > (palette?.data.length || 0)/3) ||
        (colorType === 0 && transparency.data.length !== 2) || (colorType === 2 && transparency.data.length !== 6))) throw new Error('Invalid PNG transparency');
    const safeParts = [png.slice(0,8), chunk('IHDR', ihdr.data),
      ...(colorType === 3 ? [chunk('PLTE', palette!.data)] : []),
      ...(transparency && [0,2,3].includes(colorType) ? [chunk('tRNS', transparency.data)] : []),
      chunk('IDAT',idat),chunk('IEND',new Uint8Array())];
    const safePng = new Uint8Array(safeParts.reduce((n,p)=>n+p.length,0));
    let safeOffset = 0;for(const part of safeParts){safePng.set(part,safeOffset);safeOffset+=part.length;}
    const stride = w * bpp + 1;
    stage = 'inflate';
    const inflated = await inflateZlib(idat, expanded);
    if (inflated.length !== expanded) throw new Error('Invalid PNG data length');
    // Validated alternate PNG formats may be decoded by pdf-lib within the same pixel budget.
    const alternate = bitDepth !== 8 || interlace !== 0 || ![2,6].includes(colorType);
    if (alphaOnly && (alternate || transparency)) {
      // Decode only after validating dimensions and bounded inflated size above.
      // Use pdf-lib's public embedder to normalize indexed/grayscale/16-bit pixels.
      const context = PDFContext.create();
      const embedder = await PngEmbedder.for(safePng);
      const image = context.lookup(await embedder.embedIntoContext(context)) as PDFRawStream;
      const rgb = decodePDFRawStream(image).decode();
      const mask = image.dict.lookup(PDFName.of('SMask')) as PDFRawStream | undefined;
      const alpha = mask ? decodePDFRawStream(mask).decode() : undefined;
      const pixels = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        pixels.set(rgb.subarray(i * 3, i * 3 + 3), i * 4);
        pixels[i * 4 + 3] = alpha?.[i] ?? 255;
      }
      return trimPngWhitespace(await encodeRgbaPng(w, h, pixels), threshold, true);
    }
    if (alternate) return safePng;

    stage = 'unfilter';
    // Unfilter PNG filter types 0 through 4.
    const rgba = new Uint8Array(w * h * 4);
    const prev = new Uint8Array(w * bpp);
    const cur = new Uint8Array(w * bpp);
    for (let y = 0; y < h; y++) {
      const rowOff = y * stride;
      const filter = inflated[rowOff]!;
      const src = inflated.subarray(rowOff + 1, rowOff + stride);
      if (filter === 0) {
        cur.set(src);
      } else if (filter === 1) {
        for (let i = 0; i < src.length; i++) {
          const left = i >= bpp ? cur[i - bpp]! : 0;
          cur[i] = (src[i]! + left) & 0xff;
        }
      } else if (filter === 2) {
        for (let i = 0; i < src.length; i++) cur[i] = (src[i]! + prev[i]!) & 0xff;
      } else if (filter === 3) {
        for (let i = 0; i < src.length; i++) {
          const left = i >= bpp ? cur[i - bpp]! : 0;
          cur[i] = (src[i]! + Math.floor((left + prev[i]!) / 2)) & 0xff;
        }
      } else if (filter === 4) {
        for (let i = 0; i < src.length; i++) {
          const left = i >= bpp ? cur[i - bpp]! : 0;
          const up = prev[i]!;
          const upLeft = i >= bpp ? prev[i - bpp]! : 0;
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          cur[i] = (src[i]! + pr) & 0xff;
        }
      } else {
        throw new Error('Invalid PNG filter');
      }
      for (let x = 0; x < w; x++) {
        const si = x * bpp;
        const di = (y * w + x) * 4;
        rgba[di] = cur[si]!;
        rgba[di + 1] = cur[si + 1]!;
        rgba[di + 2] = cur[si + 2]!;
        rgba[di + 3] = bpp === 4 ? cur[si + 3]! : 255;
      }
      prev.set(cur);
    }

    let minX = w,
      minY = h,
      maxX = -1,
      maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const r = rgba[i]!,
          g = rgba[i + 1]!,
          b = rgba[i + 2]!,
          a = rgba[i + 3]!;
        const nearWhite = !alphaOnly && r >= threshold && g >= threshold && b >= threshold;
        if (a < (alphaOnly ? 1 : 8) || nearWhite) {
          // treat as empty; also force transparent for re-encode cleanliness
          rgba[i + 3] = nearWhite ? 0 : a;
          continue;
        }
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
    if (maxX < minX || maxY < minY) return safePng;
    // The default retains a small border; Local matches Python alpha bounds.
    const border = alphaOnly ? 0 : 2;
    minX = Math.max(0, minX - border);
    minY = Math.max(0, minY - border);
    maxX = Math.min(w - 1, maxX + border);
    maxY = Math.min(h - 1, maxY + border);
    const nw = maxX - minX + 1;
    const nh = maxY - minY + 1;
    if (nw >= w - (alphaOnly ? 0 : 2) && nh >= h - (alphaOnly ? 0 : 2)) {
      // Almost full frame - still re-encode with transparency if RGB.
      if (colorType === 6) return safePng;
    }
    const cropped = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const si = ((minY + y) * w + (minX + x)) * 4;
        const di = (y * nw + x) * 4;
        cropped[di] = rgba[si]!;
        cropped[di + 1] = rgba[si + 1]!;
        cropped[di + 2] = rgba[si + 2]!;
        cropped[di + 3] = rgba[si + 3]!;
      }
    }
    stage = 'encode';
    return await encodeRgbaPng(nw, nh, cropped);
  } catch (error) {
    logPngRejection(png || new Uint8Array(), stage, error);
    throw new Error('Invalid, unsupported or oversized PNG');
  }
}

/** Rasterize authenticated normalized strokes on the server, preserving pen lifts. */
export async function strokePng(strokes: Uint8Array[], color: readonly number[] = [17, 17, 17], thickness: PenThickness = 'medium'): Promise<Uint8Array> {
  const w=600,h=200,rgba=new Uint8Array(w*h*4);
  const radius = 2 * PEN_THICKNESS[thickness];
  const dot=(x:number,y:number)=>{
    for(let py=Math.max(0,Math.floor(y-radius));py<=Math.min(h-1,Math.ceil(y+radius));py++)
      for(let px=Math.max(0,Math.floor(x-radius));px<=Math.min(w-1,Math.ceil(x+radius));px++){
        const alpha=Math.round(255*Math.max(0,Math.min(1,radius-Math.hypot(px-x,py-y))));
        const i=(py*w+px)*4;rgba[i]=color[0];rgba[i+1]=color[1];rgba[i+2]=color[2];rgba[i+3]=Math.max(rgba[i+3],alpha);
      }
  };
  for(const s of strokes){
    let x=s[0]/255*(w-1),y=s[1]/255*(h-1);dot(x,y);
    for(let i=2;i<s.length;i+=2){
      const nx=s[i]/255*(w-1),ny=s[i+1]/255*(h-1),steps=Math.ceil(Math.hypot(nx-x,ny-y)*2);
      for(let j=1;j<=steps;j++)dot(x+(nx-x)*j/steps,y+(ny-y)*j/steps);x=nx;y=ny;
    }
  }
  return encodeRgbaPng(w,h,rgba);
}
