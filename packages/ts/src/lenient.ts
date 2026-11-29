import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expand } from "./settings.js";
export function clean(v: unknown): string | undefined {
  if (v == null) return;
  let s = String(v).trim();
  if (s.length >= 2 && s[0] === s.at(-1) && "\"'`".includes(s[0]))
    s = s.slice(1, -1).trim();
  return s || undefined;
}
export function path(v: unknown, pdf = true, mustExist = true) {
  let s = clean(v);
  if (!s) return;
  if (/^file:/i.test(s)) s = fileURLToPath(s);
  s = resolve(expand(s));
  if (pdf && !existsSync(s) && !s.toLowerCase().endsWith(".pdf"))
    for (const e of [".pdf", ".PDF"])
      if (existsSync(s + e) || !mustExist) {
        s += e;
        break;
      }
  return s;
}
export function number(v: unknown, fallback = 0) {
  if (typeof v === "boolean") return Number(v);
  const n = Number(
    String(v ?? "")
      .trim()
      .replace(/s$/, ""),
  );
  return v == null || v === "" || !Number.isFinite(n) ? fallback : n;
}
export function bool(v: unknown, fallback = false) {
  if (v == null || v === "") return fallback;
  const s = String(v).trim().toLowerCase();
  return ["1", "true", "yes", "y", "on"].includes(s)
    ? true
    : ["0", "false", "no", "n", "off", "none", "null"].includes(s)
      ? false
      : fallback;
}
export function json(v: unknown): any {
  if (typeof v === "string" && /^[\[{]/.test(v.trim()))
    try {
      return JSON.parse(v);
    } catch {}
  return v;
}
export function delivery(v: unknown, fallback = "link") {
  const s = (clean(v) || fallback).toLowerCase().replaceAll("_", "-");
  return (
    (
      {
        local: "page",
        browser: "page",
        url: "link",
        sealed: "link",
        offline: "file",
        html: "file",
      } as Record<string, string>
    )[s] || s
  );
}
export function requestId(v: unknown) {
  const s = clean(v) || "";
  return s.match(/req_[0-9a-f]{8,}/i)?.[0] || s;
}
export function placeholder(v: unknown) {
  const s = clean(v);
  return (
    !s ||
    (!/req_[0-9a-f]{8,}/i.test(s) &&
      /[<>{}$`]|\bresult\b|request[_ ]?id|uuid|example|xxx|\.\.\./i.test(s))
  );
}
