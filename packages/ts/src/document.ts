import { SignError } from "./errors.js";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import {
  resolvePlacements,
  detectLocalPlacementsWithMeta,
  extractPageGeometry,
  pageContentStrings,
} from "@gotoquill/engine/placement";
import { textMetrics } from "@gotoquill/engine/text-metrics";
import type { Placement } from "./pdf.js";
import { renderPagePng } from "./render.js";
import { join } from "node:path";
import { privateWrite, dataRoot } from "./settings.js";
export async function planDocument(bytes: Uint8Array, a: any) {
  let result: any;
  if (a.placements?.length)
    result = {
      placements: await resolvePlacements(bytes, a.placements, {
        compatibility: "python",
      }),
      placement_info: {
        method: "explicit",
        guess: false,
        note: "Using the placements you gave.",
      },
    };
  else
    result = await detectLocalPlacementsWithMeta(bytes, {
      addDate: a.add_date,
      spots: a.spots,
    });
  if (
    a.placements?.length &&
    a.add_date &&
    !result.placements.some((p: Placement) => p.kind === "date")
  ) {
    const dates = (
      await detectLocalPlacementsWithMeta(bytes, { addDate: true })
    ).placements.filter((p) => p.kind === "date");
    for (const sig of [...result.placements]) {
      const d = dates
        .filter((p) => p.page === sig.page)
        .sort((a, b) => Math.abs(a.y! - sig.y!) - Math.abs(b.y! - sig.y!))[0];
      if (d && !result.placements.includes(d)) result.placements.push(d);
    }
  }
  if (result.placements.length > 50)
    throw new SignError("too many placements (max 50)");
  for (const p of result.placements) {
    if (p.kind && !["signature", "initials", "date"].includes(p.kind))
      throw new SignError("unknown placement kind: " + p.kind);
    p.kind ??= "signature";
    if (a.add_date && p.kind !== "date") {
      p.add_date ??= true;
      p.proof_line ??= a.proof_line !== false;
    }
    if (a.date_format) p.date_format ??= a.date_format;
  }
  return result;
}
export async function documentBoxes(
  bytes: Uint8Array,
  placements: Placement[],
) {
  const doc = await PDFDocument.load(bytes);
  return placements.map((p) => {
    const page = doc.getPage((p.page || 1) - 1),
      c = page.getCropBox();
    let x = p.x!,
      y = p.y!,
      w = p.width!,
      h = p.height!,
      pw = c.width,
      ph = c.height;
    const rotation = ((page.getRotation().angle % 360) + 360) % 360;
    if (rotation === 90) {
      [x, y, w, h] = [ph - y - h, x, h, w];
      [pw, ph] = [ph, pw];
    }
    if (rotation === 180) [x, y] = [pw - x - w, ph - y - h];
    if (rotation === 270) {
      [x, y, w, h] = [y, pw - x - w, h, w];
      [pw, ph] = [ph, pw];
    }
    return {
      page: p.page || 1,
      kind: p.kind || "signature",
      left: x / pw,
      top: y / ph,
      width: w / pw,
      height: h / ph,
      ...(p.date_format ? { date_format: p.date_format } : {}),
    };
  });
}
export async function previews(
  bytes: Uint8Array,
  placements: Placement[],
  rid: string,
  signed = false,
) {
  const doc = await PDFDocument.load(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  if (!signed)
    for (const [i, p] of placements.entries()) {
      const page = doc.getPage((p.page || 1) - 1);
      const c = p.kind === "date" ? rgb(0.9, 0.45, 0) : rgb(0.12, 0.37, 1);
      page.drawRectangle({
        x: p.x,
        y: page.getHeight() - p.y! - p.height!,
        width: p.width,
        height: p.height,
        borderColor: c,
        color: c,
        opacity: 0.18,
        borderWidth: 1.6,
      });
      page.drawText(
        `${i + 1}. ${p.kind === "date" ? "Date" : p.kind === "initials" ? "Initials" : "Sign here"}`,
        { x: p.x!, y: page.getHeight() - p.y! + 2, font, size: 7.5, color: c },
      );
    }
  const data = signed ? bytes : await doc.save(),
    paths: string[] = [];
  for (const page of [...new Set(placements.map((p) => p.page || 1))].sort(
    (a, b) => a - b,
  )) {
    const path = join(
      dataRoot(),
      "previews",
      rid,
      (signed ? "signed" : "preview") + "-" + page + ".png",
    );
    privateWrite(path, await renderPagePng(data, page, signed ? 700 : 1000));
    paths.push(path);
  }
  return signed
    ? { signed_preview_png_path: paths[0], signed_preview_png_paths: paths }
    : { preview_png_path: paths[0], preview_png_paths: paths };
}
export async function stampPlan(bytes: Uint8Array, placements: Placement[]) {
  const doc = await PDFDocument.load(bytes),
    pages = doc.getPages();
  const operations: any[] = [],
    remove_widgets: any[] = [];
  const geometries = await Promise.all(
    pages.map(async (p, i) =>
      extractPageGeometry(
        await pageContentStrings(doc, i),
        p.getWidth(),
        p.getHeight(),
        i + 1,
      ),
    ),
  );
  const free = (p: Placement, height: number, width: number, shift = 90) => {
    const page = pages[p.page! - 1],
      g = geometries[p.page! - 1];
    const obstacles = [
      ...g.texts,
      ...g.boxes,
      ...g.lines.map((l) => ({
        x: l.x0,
        y: l.y - 1,
        width: l.x1 - l.x0,
        height: 2,
      })),
    ];
    let y = p.y! + p.height! + 2;
    const x = p.x!,
      w = Math.min(page.getWidth() - 18, x + width) - x;
    while (
      y + height <=
      Math.min(page.getHeight() - 6, p.y! + p.height! + shift)
    ) {
      if (
        obstacles.every(
          (o) =>
            x + w <= o.x ||
            x >= o.x + o.width ||
            y + height <= o.y ||
            y >= o.y + o.height,
        )
      )
        return [x, y, x + w, y + height];
      y++;
    }
    return [x, p.y! + p.height! + 2, x + w, p.y! + p.height! + 2 + height];
  };
  for (const p of placements) {
    const rect = [p.x!, p.y!, p.x! + p.width!, p.y! + p.height!],
      pad = Math.min(2, p.width! / 8, p.height! / 8);
    operations.push({
      kind: p.kind === "date" ? "date" : "signature",
      page: p.page! - 1,
      rect,
      pad,
      date_format: p.date_format,
    });
    for (const f of doc.getForm().getFields())
      for (const widget of f.acroField.getWidgets()) {
        const r = widget.getRectangle(),
          page = pages.findIndex((pg) =>
            pg.node
              .Annots()
              ?.asArray()
              .some((ref) => doc.context.lookup(ref) === widget.dict),
          );
        const y = pages[page]?.getHeight() - r.y - r.height;
        if (
          page === p.page! - 1 &&
          (f.getName() === p.field_name ||
            (r.x < rect[2] &&
              r.x + r.width > rect[0] &&
              y < rect[3] &&
              y + r.height > rect[1]))
        )
          remove_widgets.push({
            page,
            name: f.getName(),
            rect: [r.x, y, r.x + r.width, y + r.height],
          });
      }
    if (p.kind === "date") continue;
    const line = free(p, 9.5, Math.max(p.width!, 120), 40);
    operations.push({
      kind: "signed_by",
      page: p.page! - 1,
      rect: line,
      date_format: p.date_format,
      font_size: 7,
      min_font_size: 5,
      baseline_inset: 2,
      color: [0.45, 0.45, 0.47],
    });
    if (p.add_date && p.proof_line !== false)
      operations.push({
        kind: "proof",
        page: p.page! - 1,
        rect: free(
          { ...p, height: Math.max(rect[3], line[3]) - p.y! },
          11,
          Math.max(p.width!, 160),
        ),
        rect_without_signed_by: free(p, 11, Math.max(p.width!, 160)),
        date_format: p.date_format,
        font_size: 8,
        baseline_inset: 2.5,
        color: [0.25, 0.25, 0.25],
      });
  }
  return {
    version: 1,
    coordinates: "cropbox-top-left",
    font: "Helvetica",
    ascent: 0.718,
    descent: -0.207,
    date_font_size: 11,
    operations,
    remove_widgets,
    zone_names: {},
    text_metrics: textMetrics.Helvetica,
  };
}
