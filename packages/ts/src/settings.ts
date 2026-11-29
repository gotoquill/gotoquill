import {
  existsSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  chmodSync,
} from "node:fs";
import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import { envGet, envInt } from "./env.js";
export function expand(s: string) {
  return s
    .replace(/^~(?=\/|$)/, homedir())
    .replace(/\$(\w+)|\$\{([^}]+)\}/g, (m, a, b) => process.env[a || b] ?? m);
}
export function dataRoot() {
  const n = join(homedir(), ".gotoquill"),
    o = join(homedir(), ".agent-sign");
  return resolve(
    expand(envGet("DATA_DIR") || (existsSync(n) || !existsSync(o) ? n : o)),
  );
}
export function configDir() {
  if (envGet("CONFIG_DIR")) return resolve(expand(envGet("CONFIG_DIR")!));
  const base =
    process.platform === "darwin"
      ? join(homedir(), "Library/Application Support")
      : process.platform === "win32"
        ? process.env.LOCALAPPDATA || join(homedir(), "AppData/Local")
        : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  const n = join(base, "gotoquill");
  return existsSync(n)
    ? n
    : existsSync(join(base, "agent-sign"))
      ? join(base, "agent-sign")
      : existsSync(join(homedir(), ".agent-sign"))
        ? join(homedir(), ".agent-sign")
        : n;
}
export function privateWrite(path: string, data: string | Uint8Array) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomBytes(6).toString("hex") + ".tmp";
  writeFileSync(tmp, data, { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
export const maxPdfBytes = () => envInt("MAX_PDF_MB", 50) * 1024 * 1024;
export const maxPages = () => envInt("MAX_PAGES", 500);
export const consentText = () =>
  envGet(
    "CONSENT_TEXT",
    "I agree that my electronic signature is the legal equivalent of my handwritten signature on this document, and I consent to signing it electronically.",
  )!;
