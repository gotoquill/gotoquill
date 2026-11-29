import { textBounds } from './text-layout.js';
import { formatDate, type DateFormat } from './dates.js';
import { INK_PALETTE, LEGACY_FONT_RGB, type Appearance } from './appearance.js';
import { PDFDocument, PDFImage, PDFFont, rgb, StandardFonts } from "pdf-lib";
import { isIdLabel } from "./labels.js";
import { getProtectedIdAreas, overlapsIdArea, extractPageGeometry, pageContentStrings, detectLocalPlacements } from "./placement.js";
import { trimPngWhitespace } from "./png.js";

export type Placement = {
  kind?: string;
  page?: number;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  field_name?: string;
  add_date?: boolean;
  proof_line?: boolean;
  date_format?: string;
  fill_document_date?: boolean;
  label?: string;
  role_hint?: string;
  source?: string;
  auto_date?: boolean;
};

export type SignerCtx = {
  appearance?: Appearance;
  legacyAppearance?: boolean;
  typedName?: string;
  initialsText?: string;
  signerName?: string;
  method?: string;
  dateIso?: string;
  dateFormat?: DateFormat;
  /** Explicit Local options preserve the existing default stamping contract. */
  local?: LocalStampContext;
};

export type LocalStampContext = {
  signedAt: Date;
  requestId: string;
  signer?: { timezone?: string | null; utc_offset_minutes?: number | null; locale?: string | null; date_format?: string | null; date_text?: string | null; typed_name?: string | null } | null;
  signedByLine?: boolean;
};

export type LocalStampOptions = LocalStampContext & {
  pdfBytes: Uint8Array;
  placements: Placement[];
  signaturePng?: Uint8Array | null;
  initialsPng?: Uint8Array | null;
  appearance?: Appearance;
  signerName?: string | null;
  typedName?: string;
};

export async function stampLocalPdf(options: LocalStampOptions): Promise<Uint8Array> {
  return stampPdf(options.pdfBytes, options.placements, options.signaturePng, options.initialsPng,
    { signerName: options.signerName || undefined, typedName: options.typedName,
      appearance: options.appearance, local: options });
}

function localDate(ctx: LocalStampContext) {
  const date = ctx.signedAt;
  const signer = ctx.signer;
  if (signer?.timezone) {
    try {
      const parts = new Intl.DateTimeFormat('en-GB', { timeZone: signer.timezone,
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
      const part = (type: string) => parts.find(p => p.type === type)!.value;
      return { iso: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}`, zone: signer.timezone };
    } catch { /* Invalid IANA name falls back to the numeric offset. */ }
  }
  const offset = signer?.utc_offset_minutes;
  const valid = typeof offset === 'number' && Number.isFinite(offset) && Math.abs(offset) <= 840;
  const local = new Date(date.getTime() + (valid ? Math.trunc(offset) : 0) * 60000);
  const abs = Math.abs(valid ? Math.trunc(offset) : 0);
  return { iso: local.toISOString().slice(0, 10), time: local.toISOString().slice(11, 16),
    zone: valid ? `UTC${offset < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}` : 'UTC' };
}

function localFormat(value: string | null | undefined, locale?: string | null): DateFormat {
  const aliases: Record<string, DateFormat> = { '%d/%m/%Y': 'DD/MM/YYYY', '%m/%d/%Y': 'MM/DD/YYYY', '%Y-%m-%d': 'YYYY-MM-DD' };
  if (value && aliases[value]) return aliases[value];
  if (['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'].includes(value || '')) return value as DateFormat;
  return /^en-us(?:-|$)/.test(locale?.toLowerCase().replaceAll('_', '-') || '') ? 'MM/DD/YYYY' : 'DD/MM/YYYY';
}

/** Validate the numeric calendar choice made by the human signing UI. */
export function localSigningDate(when: Date, signer?: LocalStampContext['signer'], requested?: string): string {
  if (signer?.date_text != null) {
    const fmt = signer.date_format, text = signer.date_text;
    if (!fmt || !['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'].includes(fmt) ||
        !/^(?:[0-9]{2}\/[0-9]{2}\/[0-9]{4}|[0-9]{4}-[0-9]{2}-[0-9]{2})$/.test(text)) throw new Error('invalid numeric signing date');
    const parts = text.split(/[-/]/);
    const iso = fmt === 'YYYY-MM-DD' ? text : `${parts[2]}-${parts[fmt === 'MM/DD/YYYY' ? 0 : 1]}-${parts[fmt === 'MM/DD/YYYY' ? 1 : 0]}`;
    if (formatDate(iso, fmt as DateFormat) !== text) throw new Error('invalid numeric signing date');
    return text;
  }
  return formatDate(localDate({signedAt: when, requestId: '', signer}).iso, localFormat(signer?.date_format || requested, signer?.locale));
}

function isValidPng(png: Uint8Array | null | undefined): png is Uint8Array {
  return !!png && png.byteLength >= 32 && png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47;
}

/** "Shay Levi" -> "S.L." (typed-initials fallback and Type-mode prefills). */
export function formatInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  if (parts.length === 1) {
    const w = parts[0]!;
    return (w[0] || "").toUpperCase() + (w.length > 1 ? "." : "");
  }
  return parts.map((p) => (p[0] || "").toUpperCase() + ".").join("");
}

export async function stampPdf(
  pdfBytes: Uint8Array,
  placements: Placement[],
  signaturePng: Uint8Array | null | undefined,
  initialsPng: Uint8Array | null | undefined,
  ctx: SignerCtx = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  if (!pages.length) throw new Error("PDF has no pages");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const scriptFont = await doc.embedFont(StandardFonts.HelveticaOblique);

  const sigBytes = signaturePng ? await trimPngWhitespace(signaturePng, 245, !!ctx.local) : null;
  const initBytes = initialsPng ? await trimPngWhitespace(initialsPng, 245, !!ctx.local) : null;

  const hasSigImg = isValidPng(sigBytes);
  const sigImg = hasSigImg ? await doc.embedPng(sigBytes!) : null;
  // Never reuse signature ink for initials spots; fall back to typed initials from name.
  let initImg: PDFImage | null = null;
  if (isValidPng(initBytes)) {
    try {
      initImg = await doc.embedPng(initBytes!);
    } catch {
      initImg = null;
    }
  }
  const ink = ctx.legacyAppearance ? LEGACY_FONT_RGB : INK_PALETTE[ctx.appearance?.ink_color || 'black'].map(v => v / 255);
  const inkColor = rgb(ink[0], ink[1], ink[2]);
  const local = ctx.local ? localDate(ctx.local) : undefined;
  const dateStr = formatDate(ctx.dateIso || new Date().toISOString().slice(0, 10), ctx.dateFormat);
  const name = (ctx.typedName || ctx.signerName || "").trim();
  if (!ctx.local && !hasSigImg && !name) throw new Error("signature image or typed name required");

  const form = doc.getForm();
  const fields = form.getFields();
  const idAreas = await getProtectedIdAreas(doc, !!ctx.local);
  // Resolve names before removing anything: multiple placements may use the same field.
  const resolved = (placements.length || ctx.local ? placements : [{ kind: "signature", page: 1, x: 72, y: 72, width: 200, height: 60 }]).filter(p => !isIdLabel(p.field_name || "")).map((p) => {
    if (!p.field_name || (!ctx.local && p.x !== undefined && p.y !== undefined && p.width !== undefined && p.height !== undefined)) return p;
    const field = fields.find((f) => f.getName() === p.field_name);
    if (!field) throw new Error(`form field not found: ${p.field_name}`);
    const widget = field.acroField.getWidgets()[0];
    if (!widget) throw new Error(`form field has no widget: ${p.field_name}`);
    const pageIdx = pages.findIndex((page) => page.node.Annots()?.asArray().some((ref) => doc.context.lookup(ref) === widget.dict));
    if (pageIdx < 0) throw new Error(`form field page not found: ${p.field_name}`);
    const r = widget.getRectangle();
    return { ...p, page: pageIdx + 1, x: r.x, y: pages[pageIdx]!.getHeight() - r.y - r.height, width: r.width, height: r.height };
  });
  const safe = resolved.filter(p => !overlapsIdArea(p, idAreas));
  if (ctx.local) {
    for (const p of safe) {
      if (!Number.isInteger(p.page ?? 1) || (p.page ?? 1) < 1 || (p.page ?? 1) > pages.length) throw new Error(`page ${p.page} out of range (1..${pages.length})`);
    }
  }
  const geometry = ctx.local ? await Promise.all(pages.map(async (page, i) =>
    extractPageGeometry(await pageContentStrings(doc, i), page.getWidth(), page.getHeight(), i + 1))) : [];
  const obstacles = geometry.map(g => [...g.texts, ...g.boxes, ...g.lines.map(l =>
    ({page: l.page, x: l.x0, y: l.y - 1, width: l.x1 - l.x0, height: 2}))]);
  const freeLine = (p: Placement, height: number, width: number, maxShift: number) => {
    const page = pages[(p.page ?? 1) - 1];
    const x = p.x!, top = p.y!, bottom = top + p.height!;
    width = Math.min(page.getWidth() - 18, x + width) - x;
    const free = (y: number) => !overlapsIdArea({ page: p.page ?? 1, x, y, width, height },
      [...obstacles[(p.page ?? 1) - 1], ...idAreas]);
    for (let y = bottom + 2; y + height <= Math.min(page.getHeight() - 6, bottom + maxShift); y++) if (free(y)) return {x, y, width, height};
    for (let y = top - height - 2; y >= Math.max(6, top - maxShift); y--) if (free(y)) return {x, y, width, height};
    return {x, y: bottom + 2, width, height};
  };
  // Automatic date filling is opt-in for Local callers. Existing explicit dates win.
  if (ctx.local && !safe.some(p => p.kind === 'date')) {
    const anchor = safe.find(p => p.add_date && p.fill_document_date !== false);
    if (anchor) {
      const dates = (await detectLocalPlacements(pdfBytes, {addDate: true})).filter(p => p.kind === 'date');
      const fieldDates = dates.filter(p => p.field_name);
      const nearby = dates.filter(p => p.page === (anchor.page ?? 1) && Math.abs(p.y! - (anchor.y! + anchor.height!)) <= 140);
      safe.push(...(fieldDates.length ? fieldDates : nearby.slice(0, 1)).map(p => ({...p, y: p.field_name ? p.y : p.y! + 0.5, date_format: anchor.date_format})));
    }
  }
  // Remove appearances, never flatten them: flattening would bake the blue fill in.
  for (const field of fields) {
    const used = safe.some((p) => p.field_name === field.getName() || field.acroField.getWidgets().some((widget) => {
      const page = pages[(p.page ?? 1) - 1];
      if (!page?.node.Annots()?.asArray().some((ref) => doc.context.lookup(ref) === widget.dict)) return false;
      const r = widget.getRectangle();
      const x = p.x ?? 72, top = p.y ?? 72;
      const y = page.getHeight() - r.y - r.height;
      return x < r.x + r.width && r.x < x + (p.width ?? 200) && top < y + r.height && y < top + (p.height ?? 60);
    }));
    if (used) {
      const widgets = field.acroField.getWidgets().map((widget) => widget.dict);
      const annotations = pages.map((page) => ({ page, refs: page.node.Annots()?.asArray().filter((ref) => widgets.some((widget) => widget === doc.context.lookup(ref))) ?? [] }));
      form.removeField(field);
      // pdf-lib 1.17 may remove appearance refs instead of widget refs from /Annots.
      for (const { page, refs } of annotations) {
        const annots = page.node.Annots();
        if (!annots) continue;
        for (let i = annots.size() - 1; i >= 0; i--) if (refs.includes(annots.get(i))) annots.remove(i);
      }
    }
  }

  for (const p of safe) {
    const kind = (p.kind || "signature").toLowerCase();
    const pageIdx = Math.max(0, Math.min(pages.length - 1, (p.page ?? 1) - 1));
    const page = pages[pageIdx]!;
    const { height: pageH } = page.getSize();
    const x = Number(p.x ?? 72);
    // Incoming coords are top-left origin; pdf-lib uses bottom-left.
    const yTop = Number(p.y ?? 72);
    const w = Number(p.width ?? (ctx.local ? 180 : kind === "date" || kind === "name" ? 120 : kind === "initials" ? 80 : 200));
    const h = Number(p.height ?? (ctx.local ? w / 3 : kind === "date" || kind === "name" ? 24 : kind === "initials" ? 40 : 60));
    const y = pageH - yTop - h;

    const pad = Math.min(2, w / 8, h / 8);
    const innerW = w - 2 * pad, innerH = h - 2 * pad;
    if (innerW <= 0 || innerH <= 0) throw new Error("placement must have positive dimensions");
    const drawText = (text: string, face: PDFFont, cap: number, color = rgb(0, 0, 0)) => {
      const [left, bottom, right, top] = textBounds(text, face);
      const size = Math.min(cap, innerW / Math.max(right - left, 0.001), innerH / Math.max(top - bottom, 0.001));
      page.drawText(text, {
        x: x + w / 2 - (left + right) * size / 2, y: y + h / 2 - (top + bottom) * size / 2,
        size, font: face, color,
      });
    };
    const drawImage = (img: PDFImage) => {
      const scale = Math.min(innerW / img.width, innerH / img.height);
      const dw = img.width * scale, dh = img.height * scale;
      page.drawImage(img, { x: x + (w - dw) / 2, y: y + pad + (innerH - dh) / 2, width: dw, height: dh });
    };
    const dateText = local ? localSigningDate(ctx.local!.signedAt, ctx.local!.signer, p.date_format) : dateStr;
    if (kind === "date") drawText(dateText, font, 11);
    else if (kind === "name") { if (name) drawText(name, font, 14); }
    else if (kind === "initials") {
      if (initImg) drawImage(initImg);
      else if (ctx.initialsText) drawText(ctx.initialsText, scriptFont, 22, inkColor);
      else if (name) drawText(formatInitials(name) || name.slice(0, 3), scriptFont, 22, inkColor);
    } else if (sigImg) drawImage(sigImg);
    else if (name && (!ctx.local || ctx.typedName)) drawText(name, scriptFont, 28, inkColor);
    if (local && kind !== 'date') {
      const anchor = { ...p, page: pageIdx + 1, x, y: yTop, width: w, height: h };
      const line = (text: string, size: number, height: number, width: number, maxShift: number, gray: number) => {
        const box = freeLine(anchor, height, width, maxShift);
        if (!overlapsIdArea({...box, page: pageIdx + 1}, idAreas)) {
          page.drawText(text, { x: box.x, y: pageH - box.y - height + (size === 8 ? 2.5 : 2),
            size, font, color: size === 8 ? rgb(gray, gray, gray) : rgb(gray, gray, 0.47) });
          obstacles[pageIdx].push({...box, page: pageIdx + 1});
        }
      };
      if (ctx.local!.signedByLine) {
        const reserved = freeLine(anchor, 9.5, Math.max(w,120), 40);
        const cleanName = name.replace(/\s+/g, ' ').slice(0, 80);
        const text = cleanName ? `Signed by ${cleanName} · ${dateText}` : `Signed · ${dateText}`;
        const width = Math.max(w, 120);
        let size = 7;
        while (size > 5 && font.widthOfTextAtSize(text, size) > width) size -= 0.25;
        line(text, size, size + 2.5, Math.min(width, font.widthOfTextAtSize(text, size) + 2), 40, 0.45);
        anchor.height = Math.max(anchor.height, reserved.y + reserved.height - anchor.y);
      }
      if (p.add_date && p.proof_line !== false) line(`Signed ${ctx.local?.signer?.date_text || formatDate(local.iso)}, ${local.time} (${local.zone})`, 8, 11, Math.max(w, 160), 90, 0.25);
    }
  }

  // Always stamp a thin audit line on the last page bottom margin when name present.
  if (name && !ctx.local) {
    const last = pages[pages.length - 1]!;
    const auditText = `Signed by ${name} via Gotoquill · ${dateStr}`;
    const auditBox = { page: pages.length, x: 36, y: last.getHeight() - 26,
      width: font.widthOfTextAtSize(auditText, 8), height: 10 };
    if (!overlapsIdArea(auditBox, idAreas)) last.drawText(auditText, {
      x: 36,
      y: 18,
      size: 8,
      font,
      color: rgb(0.35, 0.35, 0.35),
    });
  }

  if (ctx.local) {
    doc.setProducer('gotoquill');
    doc.setKeywords([`gotoquill request ${ctx.local.requestId}`]);
  }
  return doc.save();
}

export async function inspectPdf(pdfBytes: Uint8Array): Promise<{ page_count: number; pages: { page: number; width: number; height: number }[] }> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  return {
    page_count: pages.length,
    pages: pages.map((p, i) => {
      const { width, height } = p.getSize();
      return { page: i + 1, width, height };
    }),
  };
}

/** Minimal 1x1 white PNG used as placeholder page preview when no rasterizer. */
export const PLACEHOLDER_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

/** Python-compatible validation and inspection, with display sizes and form fields. */
export async function inspectLocalPdf(data: Uint8Array, maxPages = 60) {
  if (data.length < 4 || String.fromCharCode(...data.slice(0,4)) !== '%PDF') throw new Error('document is not a PDF');
  let doc: PDFDocument;
  try { doc = await PDFDocument.load(data); }
  catch (error) { throw new Error(`cannot open PDF: ${(error as Error).message}`); }
  if (doc.isEncrypted) throw new Error('encrypted PDFs are not supported');
  if (doc.getPageCount() > maxPages) throw new Error(`PDF has ${doc.getPageCount()} pages; limit is ${maxPages}`);
  const pages = doc.getPages();
  const page_sizes = pages.map(page => {
    const {width,height} = page.getCropBox();
    const sizes = Math.abs(page.getRotation().angle % 180) === 90 ? [height,width] : [width,height];
    return sizes.map(n => Math.round(n * 100) / 100);
  });
  const fields: {name:string;page:number;rect:number[]}[] = [];
  for (const field of doc.getForm().getFields()) for (const widget of field.acroField.getWidgets()) {
    const i = pages.findIndex(p => p.ref === widget.P() || p.node.Annots()?.asArray().some(ref => doc.context.lookup(ref) === widget.dict));
    if (i < 0) continue;
    const r = widget.getRectangle();
    fields.push({name:field.getName(),page:i+1,rect:[r.x,pages[i].getHeight()-r.y-r.height,r.x+r.width,pages[i].getHeight()-r.y].map(n=>Math.round(n*100)/100)});
  }
  fields.sort((a,b)=>a.page-b.page);
  return {page_count:pages.length,page_sizes,fields};
}
