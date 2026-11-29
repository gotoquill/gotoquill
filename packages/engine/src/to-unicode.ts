/** Bounded, best-effort ToUnicode reader. Unsupported/malformed maps never abort detection. */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFContext, decodePDFRawStream } from 'pdf-lib';
const MAX_BYTES = 1024 * 1024;
const MAX_ENTRIES = 65536;
export type UnicodeMap = { entries: Map<string, string>; lengths: number[] };
const hex = (s: string) => s.replace(/\s/g, '').toUpperCase();
function utf16(s: string): string {
  if (!s.length || s.length % 4 || s.length > 512) return '';
  let out = '';
  for (let i = 0; i < s.length; i += 4) out += String.fromCharCode(parseInt(s.slice(i, i + 4), 16));
  return out;
}
export function parseToUnicode(source: string): UnicodeMap {
  const result: UnicodeMap = { entries: new Map(), lengths: [] };
  if (source.length > MAX_BYTES) return result;
  source = source.replace(/%[^\r\n]*/g, '');
  const lengths = new Set<number>();
  const put = (code: string, target: string) => {
    code = hex(code); target = hex(target);
    if (![2, 4].includes(code.length) || result.entries.size >= MAX_ENTRIES) return;
    const value = utf16(target);
    if (value) { result.entries.set(code, value); lengths.add(code.length / 2); }
  };
  for (const block of source.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const pair of block[1]!.matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]+)>/gi)) {
      const n = hex(pair[1]!).length / 2;
      if ((n === 1 || n === 2) && hex(pair[2]!).length === n * 2) lengths.add(n);
    }
  }
  for (const block of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1]!.matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]+)>/gi)) put(pair[1]!, pair[2]!);
  }
  let expanded = 0;
  for (const block of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1]!.matchAll(/<([\da-f\s]+)>\s*<([\da-f\s]+)>\s*(<([\da-f\s]+)>|\[([^\]]*)\])/gi)) {
      const lo = hex(range[1]!), hi = hex(range[2]!);
      if (![2, 4].includes(lo.length) || hi.length !== lo.length) continue;
      const start = parseInt(lo, 16), end = parseInt(hi, 16);
      if (end < start || end - start >= MAX_ENTRIES) continue;
      const targets = range[5] ? [...range[5].matchAll(/<([\da-f\s]+)>/gi)].map(m => hex(m[1]!)) : null;
      const base = hex(range[4] || '');
      if (!targets && (!base.length || base.length > 8 || base.length % 4)) continue;
      for (let code = start; code <= end && expanded < MAX_ENTRIES; code++, expanded++) {
        const target = targets ? targets[code - start] : (parseInt(base, 16) + code - start).toString(16).padStart(base.length, '0');
        if (target) put(code.toString(16).padStart(lo.length, '0'), target);
      }
    }
  }
  result.lengths = [...lengths].sort((a, b) => b - a);
  return result;
}
export function decodeWithMap(bytes: string, map?: UnicodeMap): string {
  if (!map?.entries.size) return bytes;
  let out = '';
  for (let i = 0; i < bytes.length;) {
    let matched = false;
    for (const length of map.lengths) {
      if (i + length > bytes.length) continue;
      const key = Array.from(bytes.slice(i, i + length), c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('').toUpperCase();
      const value = map.entries.get(key);
      if (value !== undefined) { out += value; i += length; matched = true; break; }
    }
    // Unknown codes must not silently turn into ASCII label characters.
    if (!matched) { out += '\uFFFD'; i += map.lengths.at(-1) || 1; }
  }
  return out;
}
// Consumers can have a separate installation of pdf-lib. Dictionary keys are
// interned by that installation, so look them up using the owning dictionary.
function lookup(dict: PDFDict, key: string) {
  const entry = dict.entries().find(([name]) => name.toString() === '/' + key);
  return entry ? dict.context.lookup(entry[1]) : undefined;
}
function isObject<T>(value: unknown, type: { prototype: T; name: string }): value is T {
  return !!value && typeof value === 'object' && value.constructor.name === type.name;
}
export function pageUnicodeMaps(doc: PDFDocument, pageIndex: number): Map<string, UnicodeMap> {
  const maps = new Map<string, UnicodeMap>();
  try {
    const resources = doc.getPage(pageIndex).node.Resources();
    const fonts = resources && lookup(resources, 'Font');
    if (!(isObject(fonts, PDFDict))) return maps;
    // A total budget also bounds pages with many tiny font dictionaries.
    let totalBytes = 0, totalEntries = 0;
    for (const [name, ref] of fonts.entries().slice(0, 128)) {
      try {
        const font = doc.context.lookup(ref);
        if (!(isObject(font, PDFDict))) continue;
        const stream = lookup(font, 'ToUnicode');
        if (!(isObject(stream, PDFRawStream))) continue;
        let bytes = stream.getContents();
        if (bytes.length > MAX_BYTES) continue;
        const filter = lookup(stream.dict, 'Filter');
        const filters = isObject(filter, PDFArray) ? filter.asArray() : filter ? [filter] : [];
        if (filters.length) {
          if (filters.length !== 1 || !['/FlateDecode', '/Fl'].includes(String(filters[0]))) continue;
          // Fixed output buffer prevents a compressed CMap from allocating unbounded output.
          const dict = PDFDict.withContext(PDFContext.create());
          dict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
          const decoder = decodePDFRawStream(PDFRawStream.of(dict, bytes));
          // Bound allocation before decoding, including a single oversized flate block.
          const bounded = decoder as unknown as { ensureBuffer(size: number): Uint8Array };
          const ensure = bounded.ensureBuffer.bind(decoder);
          bounded.ensureBuffer = (size) => {
            if (size > MAX_BYTES + 1) throw new Error('CMap exceeds byte budget');
            return ensure(size);
          };
          bytes = new Uint8Array(decoder.getBytes(MAX_BYTES + 1));
        }
        totalBytes += bytes.length;
        if (bytes.length > MAX_BYTES || totalBytes > MAX_BYTES * 4) break;
        const map = parseToUnicode(new TextDecoder('latin1').decode(bytes));
        totalEntries += map.entries.size;
        if (totalEntries > MAX_ENTRIES) break;
        maps.set(name.toString(), map);
      } catch { /* malformed font/CMap: retain legacy fallback */ }
    }
  } catch { /* missing resources */ }
  return maps;
}
