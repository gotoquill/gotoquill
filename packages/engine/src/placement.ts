/**
 * Auto-detect signature / date / empty-name placements from PDF text + ruled lines
 * (+ AcroForm fields when present). Coordinates use top-left origin (same as tools.ts).
 */
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFRawStream,
  PDFRef,
  PDFDict,
  decodePDFRawStream,
} from "pdf-lib";
import { decodeWithMap, pageUnicodeMaps, type UnicodeMap } from "./to-unicode.js";
import { logicalLabel, roleHint, labelVariants, isRtlText, isSignatureLabel, isDateLabel, isNameLabel, isIdLabel, isDateField, isSignatureField } from "./labels.js";
import type { Placement } from "./pdf.js";

export type TextRun = {
  page: number;
  text: string;
  /** top-left origin */
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ProtectedArea = { page: number; x: number; y: number; width: number; height: number };

export type HLine = { page: number; x0: number; x1: number; y: number };

const INIT_RE = /^(initials|initial)\s*:?\s*[_.\-\u2013\u2014\s]*$/i;
const NAME_PREFIX_RE = /^(name|full\s*name|print\s*name)\s*:\s*(.*)$/i;
/** Role labels for a different party; Signature/Date near these are left blank. */
const SECOND_PARTY_ROLE_RE =
  /^(witness|company\s*representative|authorized\s*representative|counterparty|notary|guarantor)$/i;
/** Column / block headings like "Party A", "Party B", "Disclosing Party". */
const PARTY_HEADING_RE =
  /^(party\s*[a-d0-9]|party\s*[ab]|disclosing\s*party|receiving\s*party|licensor|licensee|seller|buyer|landlord|tenant)$/i;
/** Underscore / dash run used as a signature line in text (Claude/reportlab/HTML). */
const UNDERSCORE_RUN_RE = /[_＿]{3,}|[\u2013\u2014\-.]{6,}/;

export type DetectOpts = {
  /** Python-compatible Local planning; the existing default remains stable. */
  compatibility?: 'python';
  addDate?: boolean;
  spots?: string | number[] | number;
  /** Full name of the person signing (e.g. "Shay"). */
  signerName?: string | null;
  /** Explicit role from the request, e.g. "Party A" or "Party B". */
  signerRole?: string | null;
};

export type DetectMeta = {
  placement_info?: { method: 'form field' | 'label' | 'guess' | 'explicit'; guess: boolean; note?: string; detected_signature_spots?: number; date_spots?: number };
  placements: Placement[];
  /** Human note when some party blocks were left blank. */
  note?: string;
  unfilledBlocks?: string[];
  requiresSignerRole?: boolean;
};

function decodePdfLiteral(s: string): string {
  return s.replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|.)/gs, (_, c: string) => {
    if (/^[0-7]{1,3}$/.test(c)) return String.fromCharCode(parseInt(c, 8) & 255);
    if (c === "\r\n" || c === "\r" || c === "\n") return "";
    const escapes: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
    return escapes[c] ?? c;
  });
}

function decodeHex(hex: string): string {
  let clean = hex.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length % 2) clean += "0";
  let out = "";
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

function approxCharWidth(fontSize: number): number {
  return Math.max(4, fontSize * 0.5);
}

/** Best-effort content-stream text and geometry, with per-font ToUnicode decoding. */
export function extractPageGeometry(
  content: string,
  pageWidth: number,
  pageHeight: number,
  pageNum: number,
  fontMaps: Map<string, UnicodeMap> = new Map(),
): { texts: TextRun[]; lines: HLine[]; boxes: ProtectedArea[] } {
  const texts: TextRun[] = [];
  const lines: HLine[] = [];
  const boxes: ProtectedArea[] = [];
  const verticals: { x: number; y0: number; y1: number }[] = [];
  let a = 1,
    b = 0,
    c = 0,
    d = 1,
    e = 0,
    f = 0; // CTM
  let ta = 1,
    tb = 0,
    tc = 0,
    td = 1,
    te = 0,
    tf = 0; // text matrix
  let lineTe = 0, lineTf = 0;
  let textObjectStart = 0;
  let fontSize = 12;
  let currentFont = "";
  let leading = 12;
  let pathX = 0,
    pathY = 0,
    pathStartX = 0,
    pathStartY = 0;
  let hasPathPoint = false;
  /** Graphics-state stack for q/Q - Claude/reportlab PDFs nest cm transforms per text block. */
  const gsStack: Array<{
    currentFont: string; fontSize: number;
    a: number; b: number; c: number; d: number; e: number; f: number;
    pathX: number; pathY: number; pathStartX: number; pathStartY: number; hasPathPoint: boolean;
  }> = [];

  const applyTm = (n: number[]) => {
    ta = n[0]!;
    tb = n[1]!;
    tc = n[2]!;
    td = n[3]!;
    te = n[4]!;
    tf = n[5]!;
    lineTe = te; lineTf = tf;
  };
  /** User-space → page space via current CTM (needed for nested Claude/reportlab cm). */
  const mapUser = (x: number, y: number) => ({
    x: a * x + c * y + e,
    y: b * x + d * y + f,
  });
  const textPos = () => {
    const x = a * te + c * tf + e;
    const y = b * te + d * tf + f;
    return { x, y };
  };
  const pushText = (raw: string) => {
    const text = raw.replace(/\s+/g, " ");
    if (!text) return;
    const { x, y } = textPos();
    const size = fontSize * Math.hypot(a * tc + c * td, b * tc + d * td) || fontSize;
    const cw = approxCharWidth(fontSize) * (Math.hypot(a * ta + c * tb, b * ta + d * tb) || 1);
    // Convert PDF bottom-left baseline to top-left top of glyph box.
    const topY = pageHeight - y - size;
    const lineY = pageHeight - y; // baseline ≈ ruled-line y in top-left space

    // Text underscore/dash runs are signature lines (Claude, reportlab, HTML-to-PDF).
    // Split "Signature: ________" into label + HLine from the underscore glyph x-extent.
    const underMatch = text.match(UNDERSCORE_RUN_RE);
    if (underMatch && underMatch.index != null) {
      const underStart = underMatch.index;
      const underPart = underMatch[0]!;
      const before = text.slice(0, underStart).replace(/[:\s]+$/u, (m) => (m.includes(":") ? ":" : "")).trimEnd();
      const after = text.slice(underStart + underPart.length).trim();
      // Ignore underscore noise inside longer prose (keep as normal text).
      const looksLikeBlank =
        (!before || isSignatureLabel(before) || isDateLabel(before) || isNameLabel(before) || isIdLabel(before) || INIT_RE.test(before)) &&
        (!after || isSignatureLabel(after) || isDateLabel(after) || isNameLabel(after) || isIdLabel(after));
      if (looksLikeBlank) {
        if (before) {
          const labelText = /:$/.test(before) ? before : before;
          texts.push({
            page: pageNum,
            text: labelText,
            x,
            y: Math.max(0, topY),
            width: Math.max(cw, before.length * cw),
            height: size,
          });
        }
        const x0 = x + underStart * cw;
        const x1 = x0 + underPart.length * cw;
        if (x1 - x0 >= 24) {
          lines.push({ page: pageNum, x0, x1, y: lineY });
        }
        // Pure underscore run with no label still counts as a line.
        if (!before && after) {
          texts.push({
            page: pageNum,
            text: after,
            x: x1 + cw,
            y: Math.max(0, topY),
            width: after.length * cw,
            height: size,
          });
        }
        te += text.length * approxCharWidth(fontSize);
        return;
      }
    }

    const width = text.length * cw;
    const prev = texts.length > textObjectStart ? texts.at(-1) : undefined;
    if (fontMaps.has(currentFont) && prev && Math.abs(prev.y - topY) < 1 &&
        x - (prev.x + prev.width) < size && x >= prev.x) {
      prev.text += text;
      prev.width = Math.max(prev.width, x + width - prev.x);
      te += text.length * approxCharWidth(fontSize);
      return;
    }
    texts.push({
      page: pageNum,
      text,
      x,
      y: Math.max(0, topY),
      width,
      height: size,
    });
    te += text.length * approxCharWidth(fontSize);
  };

  const tokens: string[] = [];
  let i = 0;
  const s = content;
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "%") {
      while (i < s.length && s[i] !== "\n") i++;
      continue;
    }
    if (ch === "(") {
      let j = i + 1,
        depth = 1,
        out = "";
      while (j < s.length && depth) {
        const c2 = s[j]!;
        if (c2 === "\\") {
          out += c2 + (s[j + 1] || "");
          j += 2;
          continue;
        }
        if (c2 === "(") depth++;
        else if (c2 === ")") {
          depth--;
          if (!depth) break;
        }
        out += c2;
        j++;
      }
      tokens.push("(" + out + ")");
      i = j + 1;
      continue;
    }
    if (ch === "<" && s[i + 1] !== "<") {
      let j = i + 1;
      while (j < s.length && s[j] !== ">") j++;
      tokens.push(s.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === "[") {
      let j = i + 1,
        depth = 1;
      while (j < s.length && depth) {
        if (s[j] === "(") {
          j++;
          while (j < s.length) {
            if (s[j] === "\\") {
              j += 2;
              continue;
            }
            if (s[j] === ")") {
              j++;
              break;
            }
            j++;
          }
          continue;
        }
        if (s[j] === "[") depth++;
        else if (s[j] === "]") {
          depth--;
          if (!depth) break;
        }
        j++;
      }
      tokens.push(s.slice(i, j + 1));
      i = j + 1;
      continue;
    }
    if (ch === "/") {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_.#+-]/.test(s[j]!)) j++;
      tokens.push(s.slice(i, j));
      i = j;
      continue;
    }
    if (/[-0-9.]/.test(ch)) {
      let j = i + 1;
      while (j < s.length && /[0-9.eE+-]/.test(s[j]!)) j++;
      tokens.push(s.slice(i, j));
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < s.length && /[A-Za-z*'"]/.test(s[j]!)) j++;
    tokens.push(s.slice(i, j));
    i = j;
  }

  const num = (t: string | undefined) => Number(t);
  for (let ti = 0; ti < tokens.length; ti++) {
    const t = tokens[ti]!;
    if (t === "BT") {
      textObjectStart = texts.length;
      applyTm([1, 0, 0, 1, 0, 0]);
      continue;
    }
    if (t === "ET") continue;
    if (t === "Tm" && ti >= 6) {
      applyTm([
        num(tokens[ti - 6]),
        num(tokens[ti - 5]),
        num(tokens[ti - 4]),
        num(tokens[ti - 3]),
        num(tokens[ti - 2]),
        num(tokens[ti - 1]),
      ]);
      continue;
    }
    if ((t === "Td" || t === "TD") && ti >= 2) {
      const tx = num(tokens[ti - 2]),
        ty = num(tokens[ti - 1]);
      te = lineTe + ta * tx + tc * ty;
      tf = lineTf + tb * tx + td * ty;
      lineTe = te; lineTf = tf;
      if (t === "TD") leading = -ty;
      continue;
    }
    if (t === "TL" && ti >= 1) {
      leading = Math.abs(num(tokens[ti - 1])) || leading;
      continue;
    }
    if (t === "T*") {
      const ty = -leading;
      te = lineTe + tc * ty;
      tf = lineTf + td * ty;
      lineTe = te; lineTf = tf;
      continue;
    }
    if (t === "Tf" && ti >= 2) {
      currentFont = tokens[ti - 2]!;
      fontSize = Math.abs(num(tokens[ti - 1])) || fontSize;
      continue;
    }
    if (t === "q") {
      gsStack.push({ currentFont, fontSize, a, b, c, d, e, f, pathX, pathY, pathStartX, pathStartY, hasPathPoint });
      continue;
    }
    if (t === "Q") {
      const prev = gsStack.pop();
      if (prev) {
        currentFont = prev.currentFont; fontSize = prev.fontSize;
        a = prev.a; b = prev.b; c = prev.c; d = prev.d; e = prev.e; f = prev.f;
        pathX = prev.pathX; pathY = prev.pathY;
        pathStartX = prev.pathStartX; pathStartY = prev.pathStartY;
        hasPathPoint = prev.hasPathPoint;
      }
      continue;
    }
    if (t === "cm" && ti >= 6) {
      const na = num(tokens[ti - 6]),
        nb = num(tokens[ti - 5]),
        nc = num(tokens[ti - 4]);
      const nd = num(tokens[ti - 3]),
        ne = num(tokens[ti - 2]),
        nf = num(tokens[ti - 1]);
      const oa = a,
        ob = b,
        oc = c,
        od = d,
        oe = e,
        of_ = f;
      a = oa * na + oc * nb;
      b = ob * na + od * nb;
      c = oa * nc + oc * nd;
      d = ob * nc + od * nd;
      e = oa * ne + oc * nf + oe;
      f = ob * ne + od * nf + of_;
      continue;
    }
    if (t === "Tj" && ti >= 1 && tokens[ti - 1]!.startsWith("(")) {
      pushText(decodeWithMap(decodePdfLiteral(tokens[ti - 1]!.slice(1, -1)), fontMaps.get(currentFont)));
      continue;
    }
    if (t === "Tj" && ti >= 1 && tokens[ti - 1]!.startsWith("<")) {
      pushText(decodeWithMap(decodeHex(tokens[ti - 1]!.slice(1, -1)), fontMaps.get(currentFont)));
      continue;
    }
    if (t === "TJ" && ti >= 1 && tokens[ti - 1]!.startsWith("[")) {
      const body = tokens[ti - 1]!.slice(1, -1);
      let text = "";
      const partRe = /\((?:[^\\()]|\\.)*\)|<([0-9A-Fa-f \r\n]+)>|-?\d*\.?\d+/g;
      let m: RegExpExecArray | null;
      while ((m = partRe.exec(body))) {
        const p = m[0];
        if (p.startsWith("(")) text += decodeWithMap(decodePdfLiteral(p.slice(1, -1)), fontMaps.get(currentFont));
        else if (p.startsWith("<")) text += decodeWithMap(decodeHex(p.slice(1, -1)), fontMaps.get(currentFont));
      }
      pushText(text);
      continue;
    }
    if (t === "m" && ti >= 2) {
      const pt = mapUser(num(tokens[ti - 2]), num(tokens[ti - 1]));
      pathX = pt.x;
      pathY = pt.y;
      pathStartX = pathX;
      pathStartY = pathY;
      hasPathPoint = true;
      continue;
    }
    if (t === "l" && ti >= 2 && hasPathPoint) {
      const pt = mapUser(num(tokens[ti - 2]), num(tokens[ti - 1]));
      const x2 = pt.x,
        y2 = pt.y;
      if (Math.abs(y2 - pathY) < 1.5 && Math.abs(x2 - pathX) >= 40) {
        const x0 = Math.min(pathX, x2),
          x1 = Math.max(pathX, x2);
        const yTop = pageHeight - (pathY + y2) / 2;
        lines.push({ page: pageNum, x0, x1, y: yTop });
      }
      if (Math.abs(x2 - pathX) < 1.5 && Math.abs(y2 - pathY) >= 8) {
        verticals.push({ x: (x2 + pathX) / 2, y0: pageHeight - Math.max(y2, pathY), y1: pageHeight - Math.min(y2, pathY) });
      }
      pathX = x2;
      pathY = y2;
      continue;
    }
    if (t === "re" && ti >= 4) {
      const p0 = mapUser(num(tokens[ti - 4]), num(tokens[ti - 3]));
      const p1 = mapUser(
        num(tokens[ti - 4]) + num(tokens[ti - 2]),
        num(tokens[ti - 3]) + num(tokens[ti - 1]),
      );
      const rw = p1.x - p0.x;
      const rh = p1.y - p0.y;
      if (Math.abs(rh) > 2.5 && Math.abs(rh) <= 160 && Math.abs(rw) >= 25 && Math.abs(rw) <= 460) {
        boxes.push({ page: pageNum, x: Math.min(p0.x, p1.x), y: pageHeight - Math.max(p0.y, p1.y),
          width: Math.abs(rw), height: Math.abs(rh) });
      }
      if (Math.abs(rh) <= 2.5 && Math.abs(rw) >= 40) {
        lines.push({
          page: pageNum,
          x0: Math.min(p0.x, p1.x),
          x1: Math.max(p0.x, p1.x),
          y: pageHeight - ((p0.y + p1.y) / 2),
        });
      }
      continue;
    }
    if (t === "h" && hasPathPoint) {
      if (Math.abs(pathStartX - pathX) < 1.5 && Math.abs(pathStartY - pathY) >= 8) {
        verticals.push({ x: (pathStartX + pathX) / 2, y0: pageHeight - Math.max(pathStartY, pathY), y1: pageHeight - Math.min(pathStartY, pathY) });
      }
      if (Math.abs(pathStartY - pathY) < 1.5 && Math.abs(pathStartX - pathX) >= 40) {
        lines.push({
          page: pageNum,
          x0: Math.min(pathStartX, pathX),
          x1: Math.max(pathStartX, pathX),
          y: pageHeight - (pathStartY + pathY) / 2,
        });
      }
      continue;
    }
    if (t === "n" || t === "S" || t === "s" || t === "f" || t === "F" || t === "B" || t === "b" || t === "f*") {
      hasPathPoint = false;
      continue;
    }
  }

  // Recognize small closed boxes drawn as separate line segments as well as `re`.
  // Bound the quadratic pairing and index horizontal edges by endpoints.
  const edges = new Map<string, HLine[]>();
  const edgeKey = (x0: number, x1: number) => `${Math.round(x0)}:${Math.round(x1)}`;
  for (const line of lines.slice(0, 2000)) {
    const key = edgeKey(line.x0, line.x1);
    edges.set(key, [...(edges.get(key) || []), line]);
  }
  const sides = verticals.slice(0, 256);
  for (let i = 0; i < sides.length; i++) for (let j = i + 1; j < sides.length; j++) {
    const left = sides[i]!, right = sides[j]!;
    const x0 = Math.min(left.x, right.x), x1 = Math.max(left.x, right.x);
    if (x1 - x0 < 25 || x1 - x0 > 460 || Math.abs(left.y0 - right.y0) > 1.5 || Math.abs(left.y1 - right.y1) > 1.5) continue;
    const y0 = left.y0, y1 = left.y1;
    if (y1 - y0 > 160) continue;
    const hs = edges.get(edgeKey(x0, x1)) || [];
    if (hs.some(h => Math.abs(h.y - y0) < 1.5) && hs.some(h => Math.abs(h.y - y1) < 1.5)) {
      boxes.push({page: pageNum, x: x0, y: y0, width: x1 - x0, height: y1 - y0});
    }
  }
  void pageWidth;
  if (!texts.some(t => isRtlText(t.text))) return { texts: texts.map(t => ({...t, text: t.text.trim()})).filter(t => t.text), lines, boxes };
  const merged: TextRun[] = [];
  for (const run of texts.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const prev = merged.at(-1);
    if (prev && !(prev.text.includes(":") && run.text.includes(":") &&
        ((isDateLabel(prev.text) && isSignatureLabel(run.text)) || (isSignatureLabel(prev.text) && isDateLabel(run.text)))) && (isRtlText(prev.text) || isRtlText(run.text)) && Math.abs(prev.y - run.y) < 2 &&
        run.x >= prev.x && run.x - (prev.x + prev.width) >= -12 && run.x - (prev.x + prev.width) <= 10) {
      prev.text = prev.text.trimEnd() + " " + run.text.trimStart();
      prev.width = Math.max(prev.width, run.x + run.width - prev.x);
    } else merged.push({ ...run, text: run.text.trim() });
  }
  return { texts: merged.filter(t => t.text), lines, boxes };
}

function decodeStreamToString(stream: PDFRawStream): string {
  try {
    const decoded = decodePDFRawStream(stream);
    const u8 =
      typeof (decoded as { decode?: () => Uint8Array }).decode === "function"
        ? (decoded as { decode: () => Uint8Array }).decode()
        : ((decoded as { contents?: Uint8Array }).contents as Uint8Array | undefined);
    if (u8 && u8.length) {
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]!);
      return s;
    }
  } catch {
    /* fall through */
  }
  const bytes = stream.getContents();
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

export async function pageContentStrings(doc: PDFDocument, pageIndex: number): Promise<string> {
  const page = doc.getPage(pageIndex);
  const node = page.node;
  const contents = node.get(PDFName.of("Contents"));
  const parts: string[] = [];
  const ctx = doc.context;

  const pushRef = (ref: PDFRef) => {
    const obj = ctx.lookup(ref);
    if (obj instanceof PDFRawStream) parts.push(decodeStreamToString(obj));
  };

  if (contents instanceof PDFRef) pushRef(contents);
  else if (contents instanceof PDFArray) {
    for (let i = 0; i < contents.size(); i++) {
      const v = contents.get(i);
      if (v instanceof PDFRef) pushRef(v);
      else if (v instanceof PDFRawStream) parts.push(decodeStreamToString(v));
    }
  } else if (contents instanceof PDFRawStream) {
    parts.push(decodeStreamToString(contents));
  }
  return parts.join("\n");
}

/**
 * Find a ruled line near a label.
 * - Stacked layout: line sits slightly ABOVE the "Signature"/"Date" caption.
 * - Inline layout ("Signature: ______"): line sits on the same row, to the RIGHT
 *   of the label (label.x ~155, line x0~220). Never require the label x to fall
 *   inside the line segment.
 */
function nearestLine(lines: HLine[], page: number, label: TextRun, python = false): HLine | null {
  const right = label.x + label.width;
  const baseline = label.y + label.height;
  const candidates = lines.filter((line) => line.page === page).map((line) => {
    // Blank after a label on its baseline, or a caption beneath a rule.
    // Identical geometry rules for all field kinds and document layouts.
    const rtl = isRtlText(label.text);
    const onLeft = (rtl || python) && line.x1 <= label.x + 12 && line.x1 >= label.x - 100;
    const onRight = line.x0 >= right - 12 && line.x0 <= right + 100;
    const gap = Math.min(Math.abs(label.x - line.x1), Math.abs(line.x0 - right));
    const sameRow = Math.abs(line.y - baseline) <= (python ? 6 : 14) ||
      (python && line.y >= label.y - 2 && line.y <= baseline + 3);
    const inline = sameRow && (onLeft || onRight) && (!python || gap <= 60);
    const below = (rtl || python) && line.y >= baseline && line.y <= baseline + 36 && line.x0 <= right && line.x1 >= label.x;
    const caption = line.y <= label.y + 4 && line.y >= label.y - 48 && label.x >= line.x0 - 12 && label.x < line.x1;
    return { line, onLeft, inline, below, caption, followedByRule: sameRow && onRight };
  });
  // A rule below a caption is a fallback, never a replacement for its inline blank.
  // A wider gap can still mark an inline blank even when it is not a candidate.
  const hasInline = candidates.some(c => c.inline || c.followedByRule);
  return candidates.map(({line, onLeft, inline, below, caption}) => {
    const score = inline ? Math.abs(line.y - baseline) + Math.abs(onLeft ? label.x - line.x1 : line.x0 - right) * 0.1
      : below && !hasInline ? line.y - baseline + 8 : caption ? Math.abs(line.y - label.y) + Math.abs(line.x0 - label.x) * 0.1 + 4 : Infinity;
    return { line, score };
  }).filter(({ score }) => Number.isFinite(score)).sort((a, b) => a.score - b.score)[0]?.line || null;
}

export function fieldLabel(field: { getName(): string; acroField: { dict: PDFDict } }): string {
  const alt = field.acroField.dict.lookup(PDFName.of("TU")) as { decodeText?: () => string } | undefined;
  return `${field.getName()} ${alt?.decodeText?.() || ""}`;
}

function acroFormPlacements(doc: PDFDocument): Placement[] {
  const out: Placement[] = [];
  try {
    const form = doc.getForm();
    const fields = form.getFields();
    const pages = doc.getPages();
    for (const field of fields) {
      const name = field.getName() || "";
      const label = fieldLabel(field);
      if (isIdLabel(label)) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const widgets = ((field as any).acroField?.getWidgets?.() || []) as {
        getRectangle: () => { x: number; y: number; width: number; height: number };
        P?: () => PDFRef | undefined;
      }[];
      for (const w of widgets) {
        const rect = w.getRectangle();
        let pageIdx = 0;
        try {
          const pref = w.P?.();
          if (pref) {
            const idx = pages.findIndex((p) => p.ref === pref);
            if (idx >= 0) pageIdx = idx;
          }
        } catch {
          /* default page 0 */
        }
        const page = pages[pageIdx] || pages[0];
        if (!page) continue;
        const { height: pageH } = page.getSize();
        const topY = pageH - rect.y - rect.height;
        if (isSignatureField(label)) {
          out.push({
            kind: "signature",
            page: pageIdx + 1,
            x: rect.x,
            y: topY,
            width: Math.max(120, rect.width),
            height: Math.max(36, Math.min(90, rect.height || 60)),
            field_name: name,
          });
        } else if (isDateField(label)) {
          out.push({
            kind: "date",
            page: pageIdx + 1,
            x: rect.x,
            y: topY,
            width: Math.max(80, rect.width),
            height: Math.max(18, Math.min(36, rect.height || 24)),
            field_name: name,
          });
        }
      }
    }
  } catch {
    /* no form */
  }
  return out;
}

function fallbackPlacement(pages: { page: number; width: number; height: number }[]): Placement[] {
  const last = pages[pages.length - 1] || { page: 1, width: 612, height: 792 };
  // Mid-lower page - typical signature block, not the footer.
  const y = Math.max(96, Math.round(last.height * 0.55));
  return [
    { kind: "signature", page: last.page, x: 72, y, width: 220, height: 56 },
    {
      kind: "date",
      page: last.page,
      x: 72 + 220 + 24,
      y: y + 56 - 22,
      width: 120,
      height: 22,
    },
  ];
}

type PartyBlock = {
  heading: TextRun;
  /** Left edge of column (heading x, slightly padded). */
  x0: number;
  /** Right edge before the next column heading. */
  x1: number;
  key: string;
};

function normalizePartyKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Build side-by-side party columns from headings on the same band. */
function buildPartyBlocks(texts: TextRun[]): PartyBlock[] {
  const headings = texts
    .filter((t) => PARTY_HEADING_RE.test(t.text.trim()))
    .slice()
    .sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  if (headings.length < 2) {
    // Still useful as a single named block for matching.
    return headings.map((h) => ({
      heading: h,
      x0: h.x - 12,
      x1: h.x + Math.max(h.width, 200) + 200,
      key: normalizePartyKey(h.text),
    }));
  }
  const blocks: PartyBlock[] = [];
  // Group headings that share a baseline band (±18pt) into a row, then split columns.
  const used = new Set<number>();
  for (let i = 0; i < headings.length; i++) {
    if (used.has(i)) continue;
    const row = [headings[i]!];
    used.add(i);
    for (let j = i + 1; j < headings.length; j++) {
      if (used.has(j)) continue;
      const h = headings[j]!;
      if (h.page !== row[0]!.page) continue;
      if (Math.abs(h.y - row[0]!.y) > 18) continue;
      row.push(h);
      used.add(j);
    }
    row.sort((a, b) => a.x - b.x);
    for (let k = 0; k < row.length; k++) {
      const h = row[k]!;
      const next = row[k + 1];
      const x0 = h.x - 12;
      const x1 = next ? next.x - 12 : h.x + Math.max(280, h.width + 220);
      blocks.push({ heading: h, x0, x1, key: normalizePartyKey(h.text) });
    }
  }
  return blocks;
}

function blockContaining(blocks: PartyBlock[], label: TextRun): PartyBlock | null {
  let best: PartyBlock | null = null;
  let bestDist = Infinity;
  for (const b of blocks) {
    if (b.heading.page !== label.page) continue;
    // Heading should be above the label (or near).
    const dy = label.y - b.heading.y;
    if (dy < -20) continue;
    const mid = label.x + label.width * 0.35;
    if (mid < b.x0 - 8 || mid > b.x1 + 8) continue;
    if (dy < bestDist) {
      best = b;
      bestDist = dy;
    }
  }
  return best;
}

/**
 * Choose which party column the signer should fill.
 * Prefer explicit signerRole; else match signerName to a Name row / nearby text;
 * otherwise require disambiguation. Counterparty blocks stay blank.
 */
function pickSignerBlock(
  blocks: PartyBlock[],
  texts: TextRun[],
  opts?: DetectOpts | null,
): { chosen: PartyBlock | null; unfilled: PartyBlock[]; note?: string } {
  if (!blocks.length) return { chosen: null, unfilled: [] };
  const roleRaw = (opts?.signerRole || "").trim();
  const nameRaw = (opts?.signerName || "").trim();
  const roleKey = roleRaw ? normalizePartyKey(roleRaw) : "";
  const nameKey = nameRaw.toLowerCase();

  let chosen: PartyBlock | null = null;

  if (roleKey) {
    chosen =
      blocks.find((b) => b.key === roleKey) ||
      null;
  }

  if (!chosen && !roleKey && nameKey) {
    // Match complete name tokens in a block, never a first-party prose mention.
    const words = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const wanted = words(nameKey);
    const matches = blocks.filter((block) => texts.some((t) => {
      if (blockContaining(blocks, t) !== block) return false;
      const value = words(t.text.replace(NAME_PREFIX_RE, "$2"));
      return value === wanted || (wanted.split(" ").length === 1 && value.startsWith(wanted + " "));
    }));
    if (new Set(matches.map((b) => b.key)).size === 1) chosen = matches[0]!;
  }
  if (!chosen && blocks.length === 1 && !roleKey) chosen = blocks[0]!;

  const unfilled = blocks.filter((b) => b.key !== chosen?.key);
  let note: string | undefined;
  if (unfilled.length) {
    const names = unfilled.map((b) => b.heading.text.trim());
    note =
      `Filled ${chosen?.heading.text.trim() || "first party"} only; left blank: ${names.join(", ")}. ` +
      `Pass signer_role to fill a different party.`;
  }
  return { chosen, unfilled, note };
}

function labelInChosenBlock(label: TextRun, chosen: PartyBlock | null, blocks: PartyBlock[]): boolean {
  if (!blocks.length) return true; // no party columns → keep existing second-party filter only
  const home = blockContaining(blocks, label);
  if (!home) return true; // label not under a party heading
  if (!chosen) return false;
  return home.key === chosen.key;
}

/**
 * True when a Signature/Date/Initials label belongs under a second-party role heading.
 * Prefers a role ABOVE the label (smaller top-left y) within ~100px; ignores roles below
 * so a Witness block lower on the page does not steal the Contractor signature above it.
 */
function nearSecondPartyRole(roles: TextRun[], label: TextRun): boolean {
  let best: TextRun | null = null;
  let bestDy = Infinity;
  for (const role of roles) {
    if (role.page !== label.page) continue;
    // Role should be above or roughly level with the ink label.
    const dy = label.y - role.y; // positive => role above label in top-left space
    if (dy < -12 || dy > 100) continue;
    if (label.x + label.width < role.x - 40) continue;
    if (label.x > role.x + Math.max(role.width, 200) + 40) continue;
    if (dy < bestDy) {
      best = role;
      bestDy = dy;
    }
  }
  return !!best;
}

function placementFromLabel(
  kind: "signature" | "initials" | "date",
  label: TextRun,
  lines: HLine[],
  python = false,
): Placement {
  const line = nearestLine(lines, label.page, label, python);
  const boxH = kind === "date" ? 22 : kind === "initials" ? 36 : 48;
  const minW = kind === "date" ? 90 : kind === "initials" ? 70 : 160;
  const maxW = kind === "date" ? 200 : kind === "initials" ? 140 : 280;
  if (line && python) {
    const width = Math.min(kind === 'date' ? 160 : 220, line.x1 - line.x0);
    if (!isRtlText(label.text) && line.y > label.y + label.height + 6) {
      const height = kind === 'date' ? 14 : Math.max(16, Math.min(44.5, line.y - label.y - label.height - 1));
      return {kind, page:label.page, x:line.x0, y:line.y-height-1, width, height,
        label:logicalLabel(label.text), role_hint:roleHint(label.text), source:'label'};
    }
    return { kind, page: label.page, x: line.x0, y: line.y - (kind === 'date' ? 14.5 : 45.5),
      width, height: kind === 'date' ? 14 : 44.5, label: logicalLabel(label.text), role_hint: roleHint(label.text), source: 'label' };
  }
  if (line) {
    // Ink goes on the line segment - for inline labels, that is to the RIGHT of
    // the word "Signature:" / "Date:", never overlapping the label itself.
    let x0 = line.x0;
    if (!isRtlText(label.text) && line.y >= label.y + label.height * 0.5 && x0 < label.x + label.width * 0.5) {
      x0 = Math.min(line.x1 - minW, Math.max(line.x0, label.x + label.width + 6));
    }
    const width = isRtlText(label.text) ? Math.min(maxW, line.x1 - x0) : Math.min(maxW, Math.max(minW, line.x1 - x0));
    // Sit just above the ruled line (box bottom ≈ line.y).
    const yTop = Math.max(kind === "date" ? 12 : 16, line.y - boxH + 2);
    return { kind, page: label.page, x: x0, y: yTop, width, height: boxH };
  }
  // No ruled line - place immediately to the right of the label on its baseline.
  return {
    kind,
    page: label.page,
    x: isRtlText(label.text) ? label.x - (kind === "date" ? 120 : kind === "initials" ? 90 : 220) - 8 : label.x + label.width + 8,
    y: Math.max(8, label.y - (kind === "date" ? 4 : 10)),
    width: kind === "date" ? 120 : kind === "initials" ? 90 : 220,
    height: boxH,
  };
}

function dateBeside(sig: Placement): Placement {
  const sw = sig.width ?? 200;
  const sh = sig.height ?? 48;
  return {
    kind: "date",
    page: sig.page,
    x: (sig.x ?? 72) + sw + 24,
    y: (sig.y ?? 72) + Math.max(0, sh - 22),
    width: 120,
    height: 22,
  };
}

/** Signature + Name + Date stacks with ~72pt row gaps need ~160pt (official sample NDA). */
const DATE_LABEL_BELOW_SIGNATURE = 220;

/** Keep a fallback date inside the chosen party column instead of the neighbor's signature. */
function dateForSignature(sig: Placement, column?: { x0: number; x1: number } | null): Placement {
  const beside = dateBeside(sig);
  if (!column) return beside;
  const width = beside.width ?? 120;
  const bx = beside.x ?? 0;
  if (bx >= column.x0 - 8 && bx + width <= column.x1 + 8) return beside;
  const x = Math.max(column.x0, sig.x ?? column.x0);
  return {
    kind: "date",
    page: sig.page,
    x,
    y: (sig.y ?? 72) + (sig.height ?? 48) + 8,
    width: Math.min(120, Math.max(90, column.x1 - x)),
    height: 22,
  };
}

/**
 * Detect placements when the caller did not supply explicit boxes.
 * Prefers AcroForm signature fields, else all primary-signer "Signature"/"Initials"/"Date"/"Name"
 * labels + ruled lines. Second-party spots (Witness, Company representative, etc.) are skipped.
 */

export function clampPlacements(
  placements: Placement[],
  pageInfos: { page: number; width: number; height: number }[],
): Placement[] {
  return placements.map((p) => {
    const pageNum = p.page ?? 1;
    const info = pageInfos.find((x) => x.page === pageNum) || pageInfos[pageInfos.length - 1] || {
      page: 1,
      width: 612,
      height: 792,
    };
    const pw = Math.max(1, info.width || 612);
    const ph = Math.max(1, info.height || 792);
    const kind = (p.kind || "signature").toLowerCase();
    let width = Number(p.width ?? (kind === "date" ? 120 : kind === "initials" ? 80 : 200));
    let height = Number(p.height ?? (kind === "date" ? 22 : kind === "initials" ? 36 : 48));
    width = Math.min(Math.max(12, width), pw - 16);
    height = Math.min(Math.max(10, height), ph - 16);
    let x = Number(p.x ?? 72);
    let y = Number(p.y ?? 72);
    x = Math.min(Math.max(8, x), Math.max(8, pw - width - 8));
    y = Math.min(Math.max(8, y), Math.max(8, ph - height - 8));
    return { ...p, page: pageNum, x, y, width, height };
  });
}

/** ID rectangles are excluded even when explicit coordinates or profile values are supplied. */
export function overlapsIdArea(p: Placement, areas: ProtectedArea[]): boolean {
  return areas.some(r => r.page === (p.page ?? 1) && (p.x ?? 72) < r.x + r.width &&
    r.x < (p.x ?? 72) + (p.width ?? 200) && (p.y ?? 72) < r.y + r.height &&
    r.y < (p.y ?? 72) + (p.height ?? 60));
}
function protectedIdAreas(doc: PDFDocument, texts: TextRun[], lines: HLine[], boxes: ProtectedArea[], python = false): ProtectedArea[] {
  const out: ProtectedArea[] = [];
  for (const field of doc.getForm().getFields()) {
    if (!isIdLabel(fieldLabel(field))) continue;
    for (const widget of field.acroField.getWidgets()) {
      const index = doc.getPages().findIndex(p => p.ref === widget.P() ||
        p.node.Annots()?.asArray().some(ref => doc.context.lookup(ref) === widget.dict));
      if (index < 0) continue;
      const r = widget.getRectangle();
      out.push({ page: index + 1, x: r.x, y: doc.getPage(index).getHeight() - r.y - r.height, width: r.width, height: r.height });
    }
  }
  for (const label of texts) {
    if (!isIdLabel(label.text) || isSignatureLabel(label.text)) continue;
    const candidates = boxes.filter(b => b.page === label.page && b.y <= label.y + label.height + 5 &&
      b.y + b.height >= label.y - 5).map(b => ({ b,
        gap: Math.max(0, label.x - b.x - b.width, b.x - label.x - label.width) }))
      .filter(c => c.gap <= 130).sort((a,b) => a.gap - b.gap);
    if (candidates.length) { out.push(candidates[0]!.b); continue; }
    const line = nearestLine(lines, label.page, label, python);
    if (line) out.push({ page: line.page, x: line.x0, y: line.y - 30, width: line.x1 - line.x0, height: 32 });
    else if (label.text.includes(":")) out.push({ page: label.page,
      x: isRtlText(label.text) ? label.x - 128 : label.x + label.width + 8,
      y: label.y - 4, width: 120, height: label.height + 8 });
  }
  return out;
}
export async function getProtectedIdAreas(doc: PDFDocument, python = false): Promise<ProtectedArea[]> {
  // pdf-lib names and classes are interned per installation.
  if (!(doc instanceof PDFDocument)) doc = await PDFDocument.load(await (doc as PDFDocument).save(), { ignoreEncryption: true });
  const texts: TextRun[] = [], lines: HLine[] = [], boxes: ProtectedArea[] = [];
  for (let i = 0; i < doc.getPageCount(); i++) {
    const page = doc.getPage(i);
    const g = extractPageGeometry(await pageContentStrings(doc, i), page.getWidth(), page.getHeight(), i + 1, pageUnicodeMaps(doc, i));
    texts.push(...g.texts); lines.push(...g.lines); boxes.push(...g.boxes);
  }
  return protectedIdAreas(doc, texts, lines, boxes, python);
}

export async function detectPlacements(
  pdfBytes: Uint8Array,
  opts?: DetectOpts | null,
): Promise<Placement[]> {
  const meta = await detectPlacementsWithMeta(pdfBytes, opts);
  return meta.placements;
}

export async function detectPlacementsWithMeta(
  pdfBytes: Uint8Array,
  opts?: DetectOpts | null,
): Promise<DetectMeta> {
  const python = opts?.compatibility === 'python';
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageInfos = pages.map((p, i) => {
    const { width, height } = p.getSize();
    return { page: i + 1, width, height };
  });

  const formPlacements = acroFormPlacements(doc);
  const placements: Placement[] = [];

  const allTexts: TextRun[] = [];
  const allLines: HLine[] = [];
  const allBoxes: ProtectedArea[] = [];
  for (let i = 0; i < pages.length; i++) {
    const { width, height } = pages[i]!.getSize();
    let content = "";
    try {
      content = await pageContentStrings(doc, i);
    } catch {
      content = "";
    }
    if (content) {
      const g = extractPageGeometry(content, width, height, i + 1, pageUnicodeMaps(doc, i));
      allTexts.push(...g.texts);
      allLines.push(...g.lines);
      allBoxes.push(...g.boxes);
    }
  }

  const idAreas = protectedIdAreas(doc, allTexts, allLines, allBoxes, python);
  const secondPartyRoles = allTexts.filter((t) => SECOND_PARTY_ROLE_RE.test(t.text.trim()));
  const partyBlocks = python ? [] : buildPartyBlocks(allTexts);
  const { chosen: signerBlock, unfilled: unfilledBlocks, note: partyNote } = pickSignerBlock(
    partyBlocks,
    allTexts,
    opts,
  );
  if (partyBlocks.length && !signerBlock) {
    return { placements: [], requiresSignerRole: true,
      note: "Signer party is ambiguous. Pass signer_role matching a party heading.",
      unfilledBlocks: partyBlocks.map((b) => b.heading.text.trim()) };
  }
  const allSigLabels = allTexts.filter((t) => isSignatureLabel(t.text));
  const secondPartySigLabels = allSigLabels.filter((t) => nearSecondPartyRole(secondPartyRoles, t));

  const skipLabel = (label: TextRun): boolean => {
    if (python) return false;
    if (nearSecondPartyRole(secondPartyRoles, label)) return true;
    if (!labelInChosenBlock(label, signerBlock, partyBlocks)) return true;
    return false;
  };

  const linesFor = (label: TextRun) => allLines.filter((line) => {
    if (overlapsIdArea({page: line.page, x: line.x0, y: line.y - 1, width: line.x1 - line.x0, height: 2}, idAreas)) return false;
    const home = blockContaining(partyBlocks, label);
    return !home || (line.page === label.page && line.x0 >= home.x0 && line.x0 < home.x1);
  });

  // Signature / initials: AcroForm first, else every primary-signer label+line
  const ownedFormPlacements = formPlacements.filter((p) => !skipLabel({
    page: p.page || 1, text: p.field_name || "", x: p.x || 0, y: p.y || 0,
    width: p.width || 0, height: p.height || 0,
  }));
  const formSigs = ownedFormPlacements.filter((p) => {
    const k = (p.kind || "").toLowerCase();
    return k === "signature" || k === "initials";
  });
  if (formSigs.length) {
    placements.push(...formSigs);
  } else {
    const sigLabels = allSigLabels.filter((t) => !skipLabel(t));
    sigLabels.sort((a, b) => a.page - b.page || a.y - b.y);
    for (const label of sigLabels) {
      // Extended English phrases need field evidence so prose and headings do not become ink targets.
      const bareLabel = isRtlText(label.text) || labelVariants(label.text).some(s =>
        /^(signature|sign\s*here|signatory|firma|unterschrift|assinatura)$/i.test(s));
      if ((!python && bareLabel) || nearestLine(linesFor(label), label.page, label, python) || /[:：]/.test(label.text)) {
        placements.push(placementFromLabel("signature", label, linesFor(label), python));
      }
    }

    const initLabels = allTexts
      .filter((t) => !python && INIT_RE.test(t.text.trim()))
      .filter((t) => !skipLabel(t));
    initLabels.sort((a, b) => a.page - b.page || a.y - b.y);
    for (const label of initLabels) {
      placements.push(placementFromLabel("initials", label, linesFor(label)));
    }
  }

  // Date: AcroForm first, else every Date label near a primary spot (skip second-party dates)
  const formDates = ownedFormPlacements.filter((p) => p.kind === "date");
  if (formDates.length) {
    placements.push(...formDates);
  } else {
    const primaryInk = placements.filter((p) => {
      const k = (p.kind || "signature").toLowerCase();
      return k === "signature" || k === "initials";
    });

    const dateBesideSecondParty = (label: TextRun): boolean => {
      if (skipLabel(label)) return true;
      // Date on the same row as a Witness/Company Signature (often to the right).
      return secondPartySigLabels.some((sig) => sig.page === label.page && Math.abs(sig.y - label.y) <= 36);
    };

    const dateLabels = allTexts
      .filter((t) => isDateLabel(t.text))
      .filter((t) => !dateBesideSecondParty(t));
    dateLabels.sort((a, b) => a.page - b.page || a.y - b.y);
    for (const label of dateLabels) {
      // Inline layouts put Date on the next row. Signature + Name + Date stacks
      // can sit ~160pt below the signature box (72pt row gaps on the sample NDA).
      // Compare against the signature band (top→bottom), not only the box top.
      const nearPrimary = primaryInk.some((p) => {
        if ((p.page ?? 1) !== label.page) return false;
        const top = p.y ?? 0;
        const bottom = top + (p.height ?? 48);
        return label.y >= top - 40 && label.y <= bottom + DATE_LABEL_BELOW_SIGNATURE;
      });
      if (!nearPrimary) continue;
      if (!python || nearestLine(linesFor(label), label.page, label, true)) {
        placements.push(placementFromLabel("date", label, linesFor(label), python));
      }
    }

    // Only synthesize a date-beside when the PDF has no usable Date label.
    // Inline layouts put Date on a row below Signature - never reuse the sig line.
    const datesFromLabels = placements.filter((p) => (p.kind || "").toLowerCase() === "date");
    if (!python && !datesFromLabels.length) {
      for (const sig of primaryInk.filter((p) => (p.kind || "signature").toLowerCase() === "signature")) {
        placements.push(dateForSignature(sig, signerBlock));
      }
    }
  }

  // Empty Name label → fill with signer (first empty primary name only).
  // Never write a name when one is already printed next to the label (avoids "Shay Shay").
  const nameAlreadyPrinted = (label: TextRun): boolean => {
    const right = label.x + label.width;
    return allTexts.some((t) => {
      if (t.page !== label.page) return false;
      if (t === label) return false;
      if (blockContaining(partyBlocks, t) !== blockContaining(partyBlocks, label)) return false;
      if (Math.abs(t.y - label.y) > 10) return false;
      if (isRtlText(label.text)) {
        if (t.x > label.x + 4 || t.x + t.width < label.x - 220) return false;
      } else {
        if (t.x + t.width < right - 4 || t.x > right + 220) return false;
      }
      const raw = t.text.trim();
      if (!raw || UNDERSCORE_RUN_RE.test(raw)) return false;
      if (/^(signature|date|name)\s*:?$/i.test(raw)) return false;
      // Real printed name / value (letters)
      return /[\p{L}]{2,}/u.test(raw);
    });
  };

  for (const t of allTexts) {
    if (python) break;
    if (skipLabel(t) || isIdLabel(t.text)) continue;
    const raw = t.text.trim();
    const m = raw.match(NAME_PREFIX_RE);
    if (m) {
      const rest = (m[2] || "").replace(/[_\.\s]/g, "");
      if (rest.length >= 2) continue; // already filled in same run
      if (nameAlreadyPrinted(t)) continue;
      placements.push({
        kind: "name",
        page: t.page,
        x: t.x + Math.min(t.width, approxCharWidth(t.height) * 6) + 8,
        y: t.y,
        width: 200,
        height: Math.max(16, t.height + 4),
      });
      break;
    }
    if (isNameLabel(raw)) {
      if (nameAlreadyPrinted(t)) continue;
      // Prefer underscore line to the right when present
      const line = nearestLine(linesFor(t), t.page, t);
      if (isRtlText(t.text) && !line) continue;
      const x0 = line ? (isRtlText(t.text) ? line.x0 : Math.max(line.x0, t.x + t.width + 4)) : isRtlText(t.text) ? t.x - 208 : t.x + t.width + 8;
      const width = line ? Math.min(200, Math.max(80, line.x1 - x0)) : 200;
      placements.push({
        kind: "name",
        page: t.page,
        x: x0,
        y: t.y,
        width,
        height: Math.max(16, t.height + 4),
      });
      break;
    }
  }

  if (python) {
    const ranks: Record<string, number> = {'signer?': 0, unknown: 1, 'official?': 2};
    for (const p of placements) {
      p.label = logicalLabel(p.label || p.field_name || ''); p.role_hint = roleHint(p.label);
    }
    placements.sort((a,b) => Number(a.kind === 'date') - Number(b.kind === 'date') ||
      ranks[a.role_hint!] - ranks[b.role_hint!] || (a.page! - b.page!) ||
      Math.round(a.y! / 4) - Math.round(b.y! / 4) || a.x! - b.x!);
  }
  const method = formSigs.length ? 'form field' : placements.some(p => p.kind === 'signature') ? 'label' : 'guess';
  if (python && !opts?.addDate) {
    for (let i = placements.length - 1; i >= 0; i--) if (placements[i].kind === 'date') placements.splice(i, 1);
  }
  let finalPlacements: Placement[];
  if (!placements.some((p) => {
    const k = (p.kind || "signature").toLowerCase();
    return k === "signature" || k === "initials";
  })) {
    const last = pageInfos.at(-1)!;
    finalPlacements = python ? [{kind: 'signature', page: last.page, x: last.width - 252,
      y: last.height - 132, width: 180, height: 60}] : clampPlacements(fallbackPlacement(pageInfos), pageInfos);
  } else {
    finalPlacements = clampPlacements(placements, pageInfos);
  }
  return {
    placements: finalPlacements.filter(p => !overlapsIdArea(p, idAreas)),
    ...(python ? { placement_info: {method, guess: method === 'guess'} } : {}),
    note: partyNote,
    unfilledBlocks: unfilledBlocks.map((b) => b.heading.text.trim()),
  };
}


/** Explicit ink placements are the complete field list, in top-left PDF points.
 * Do not infer a party, move a box to another detected line, or add detected fields.
 * Detection is only used when the caller has not supplied any ink placements.
 */
export async function resolvePlacements(
  pdfBytes: Uint8Array,
  explicit: Placement[] | null | undefined,
  opts?: DetectOpts | null,
): Promise<Placement[]> {
  return (await resolvePlacementsWithMeta(pdfBytes, explicit, opts)).placements;
}

export function hasExplicitInk(placements: Placement[]): boolean {
  return placements.some((p) => p && ["signature", "initials"].includes((p.kind || "signature").toLowerCase()));
}

export async function resolvePlacementsWithMeta(
  pdfBytes: Uint8Array,
  explicit: Placement[] | null | undefined,
  opts?: DetectOpts | null,
): Promise<DetectMeta> {
  const list = Array.isArray(explicit) ? explicit.filter(Boolean) : [];
  if (!hasExplicitInk(list)) return detectPlacementsWithMeta(pdfBytes, opts);

  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const pages = doc.getPages().map((p, i) => ({ page: i + 1, ...p.getSize() }));
  const fields = list.some(p => p.field_name) ? doc.getForm().getFields() : [];
  const idAreas = await getProtectedIdAreas(doc);
  const resolved = list.filter(p => !isIdLabel(p.field_name || "")).map(p => {
    if (!p.field_name || [p.x, p.y, p.width, p.height].every(v => v !== undefined)) return p;
    // Resolve only the named target; this is not signature/party auto-detection.
    const field = fields.find(f => f.getName() === p.field_name);
    const widget = field?.acroField.getWidgets()[0];
    if (!widget) throw new Error("Explicit form field unavailable");
    const pageIndex = doc.getPages().findIndex(page => page.ref === widget.P());
    if (pageIndex < 0) throw new Error("Explicit form field page unavailable");
    const rect = widget.getRectangle();
    return { page: pageIndex + 1, x: rect.x, y: pages[pageIndex]!.height - rect.y - rect.height,
      width: rect.width, height: rect.height, ...p };
  });
  for (const p of resolved) {
    const page = p.page ?? 1;
    if (!Number.isInteger(page) || page < 1 || page > pages.length) throw new Error("Explicit placement page unavailable");
  }
  const out: Placement[] = [];
  for (const p of clampPlacements(resolved, pages)) {
    // A repeated form-field reference or essentially identical ink box is one target.
    // Distinct signature/initials boxes remain distinct, even on the same page.
    const duplicate = hasExplicitInk([p]) && out.some((q) => {
      if (!hasExplicitInk([q]) || p.page !== q.page) return false;
      if (p.field_name && p.field_name === q.field_name) return true;
      const w = Math.max(0, Math.min(p.x! + p.width!, q.x! + q.width!) - Math.max(p.x!, q.x!));
      const h = Math.max(0, Math.min(p.y! + p.height!, q.y! + q.height!) - Math.max(p.y!, q.y!));
      return w * h >= 0.9 * Math.max(p.width! * p.height!, q.width! * q.height!);
    });
    if (!duplicate && !overlapsIdArea(p, idAreas)) out.push(p);
  }
  return { placements: out };
}

/** Local planning follows Python. Dates are opt-in; ambiguous parties retain all spots. */
export async function detectLocalPlacementsWithMeta(data: Uint8Array, opts: DetectOpts = {}) {
  const result = await detectPlacementsWithMeta(data, {...opts, compatibility: 'python'});
  const sigs = result.placements.filter(p => p.kind !== 'date');
  let selected = sigs;
  const spots = opts.spots;
  if (spots != null && spots !== 'all' && spots !== '') {
    const numbers = spots === 'first' ? [1] : spots === 'last' ? [sigs.length] : Array.isArray(spots) ? spots : String(spots).split(',').map(Number);
    selected = numbers.map(n => {
      if (!Number.isInteger(n) || n < 1 || n > sigs.length) throw new Error(`spot ${n} out of range: ${sigs.length} signature spot(s) were detected`);
      return sigs[n - 1];
    });
  }
  const dates: Placement[] = [];
  if (opts.addDate) for (const s of selected) {
    let best: Placement | undefined, distance = Infinity;
    for (const d of result.placements.filter(p => p.kind === 'date')) {
      const dy = Math.abs(d.y! + d.height!/2 - s.y! - s.height!/2);
      const score = dy * 2 + Math.abs(d.x! + d.width!/2 - s.x! - s.width!/2) * .3;
      if (s.page === d.page && !dates.includes(d) && dy <= 160 && score < distance) {best=d; distance=score;}
    }
    if (best) dates.push(best);
  }
  result.placements = [...selected, ...dates.map(d => ({...d, auto_date: true}))];
  const info = result.placement_info!;
  info.detected_signature_spots = info.guess ? 0 : sigs.length;
  info.note = info.guess ? 'No signature label, box or field was found, so the signature was placed at the bottom right of the last page. This is a GUESS: show the preview to the user and pass explicit placements if it is wrong.' :
    `Found ${sigs.length} signature spot(s) by ${info.method === 'form field' ? 'form field' : "label ('" + sigs.slice(0,5).map(s => s.label || '').join("', '") + "')"}${selected.length !== sigs.length ? `; signing ${selected.length} of them` : ''}.`;
  if (opts.addDate) {info.date_spots = dates.length; if (dates.length) info.note += ` Date goes in ${dates.length} detected date spot(s).`;}
  return result;
}
export async function detectLocalPlacements(data: Uint8Array, opts: DetectOpts = {}) {
  return (await detectLocalPlacementsWithMeta(data, opts)).placements;
}
