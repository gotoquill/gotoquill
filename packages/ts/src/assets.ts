import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
declare const __GOTOQUILL_ASSETS__: Record<string, string> | undefined;
export const asset = (p: string) => {
  if (typeof __GOTOQUILL_ASSETS__ !== "undefined") {
    if (!(p in __GOTOQUILL_ASSETS__)) throw new Error("Unknown asset: " + p);
    return __GOTOQUILL_ASSETS__[p];
  }
  return readFileSync(new URL("../assets/" + p, import.meta.url), "utf8");
};
export const signingPage = (mode = "browser") =>
  asset("static/sign.html").replace("__GOTOQUILL_MODE__", mode);
const safe = (v: unknown) =>
  JSON.stringify(v)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");
export function offlineHtml(data: any) {
  let html = asset("static/offline.html");
  for (const [token, file] of [
    ["__PDF_LIB__", "pdf-lib.min.js"],
    ["__PDF_JS__", "pdf.min.mjs"],
    ["__PDF_WORKER__", "pdf.worker.min.mjs"],
  ])
    html = html.replace(
      token,
      Buffer.from(asset("web/vendor/" + file)).toString("base64"),
    );
  const licenses = Object.fromEntries(
    ["LICENSE.pdf-lib", "LICENSE.pdfjs"].map((f) => [
      f,
      asset("web/vendor/" + f),
    ]),
  );
  return html
    .replace("__PDF_LICENSES__", safe(licenses))
    .replace(
      "__TITLE__",
      String(data.document_name)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll('"', "&quot;") + " - sign",
    )
    .replace("/*__DATA__*/null", safe(data));
}
export function sealedHtml(fragment: string) {
  let page = asset("web/index.html");
  const js = asset("web/sign.js").replaceAll("</", "<\\/"),
    boot = "window.GOTOQUILL_SEALED=" + safe(fragment) + ";";
  const hash = (s: string) =>
    "'sha256-" + createHash("sha256").update(s).digest("base64") + "'";
  return page
    .replace("script-src 'self'", "script-src " + hash(boot) + " " + hash(js))
    .replace(
      '<script src="sign.js"></script>',
      `<script>${boot}</script>\n<script>${js}</script>`,
    );
}
