import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request } from "node:https";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { SignError } from "./errors.js";
import { maxPdfBytes, dataRoot, privateWrite } from "./settings.js";
import { path, clean } from "./lenient.js";
import { randomBytes } from "node:crypto";
const blocked = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  blocked.addSubnet(ip, bits);
const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
for (const [ip, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(ip, bits, "ipv6");
const publicExceptions6 = new BlockList();
for (const [ip, bits] of [["2001:3::", 32], ["2001:4:112::", 48], ["2001:20::", 28], ["2001:30::", 28]] as const)
  publicExceptions6.addSubnet(ip, bits, "ipv6");
for (const ip of ["2001:1::1", "2001:1::2", "2001:1::3"])
  publicExceptions6.addAddress(ip, "ipv6");
export function publicIp(ip: string) {
  const family = isIP(ip);
  return family === 4
    ? ["192.0.0.9", "192.0.0.10"].includes(ip) || !blocked.check(ip, "ipv4")
    : family === 6 && global6.check(ip, "ipv6") &&
      (!blocked.check(ip, "ipv6") || publicExceptions6.check(ip, "ipv6"));
}
/** User-provided pdf_url only. Validate every DNS answer and pin the TLS connection. */
export async function fetchPdf(url: string, hop = 0): Promise<Buffer> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new SignError(
      "pdf_url must resolve only to public HTTPS destinations",
    );
  }
  if (
    u.protocol !== "https:" ||
    (u.port && u.port !== "443") ||
    u.username ||
    u.password ||
    u.hash
  )
    throw new SignError(
      "pdf_url must resolve only to public HTTPS destinations",
    );
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new SignError(
      "pdf_url must resolve only to public HTTPS destinations",
    );
  }
  if (!addresses.length || addresses.some((a) => !publicIp(a.address)))
    throw new SignError(
      "pdf_url must resolve only to public HTTPS destinations",
    );
  const r = await new Promise<{
    status: number;
    headers: Record<string, any>;
    bytes: Buffer;
  }>((yes, no) => {
    const req = request(
      u,
      {
        lookup: ((_host: any, _opts: any, cb: any) =>
          cb(null, addresses[0].address, addresses[0].family)) as any,
        headers: {
          Accept: "application/pdf",
          "Accept-Encoding": "identity",
          "User-Agent": "gotoquill",
        },
      },
      (res) => {
        const length = res.headers["content-length"];
        if (
          length &&
          (!/^\d+$/.test(length) ||
            Number(length) > Math.min(maxPdfBytes(), 50 * 1024 * 1024))
        ) {
          req.destroy(new SignError("pdf_url body exceeds max size", 413));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > Math.min(maxPdfBytes(), 50 * 1024 * 1024)) {
            req.destroy(new SignError("pdf_url body exceeds max size", 413));
            return;
          }
          chunks.push(c);
        });
        res.on("error", no);
        res.on("end", () =>
          yes({
            status: res.statusCode || 0,
            headers: res.headers,
            bytes: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.setTimeout(30000, () =>
      req.destroy(new SignError("pdf_url fetch timed out")),
    );
    const deadline = setTimeout(
      () => req.destroy(new SignError("pdf_url fetch timed out")),
      30000,
    );
    req.on("close", () => clearTimeout(deadline));
    req.on("error", no);
    req.end();
  });
  if ([301, 302, 303, 307, 308].includes(r.status)) {
    if (hop >= 3 || !r.headers.location)
      throw new SignError("pdf_url redirect limit exceeded");
    return fetchPdf(new URL(r.headers.location, u).href, hop + 1);
  }
  if (r.status !== 200)
    throw new SignError(`pdf_url fetch failed: HTTP ${r.status}`);
  if (
    r.headers["content-encoding"] &&
    r.headers["content-encoding"] !== "identity"
  )
    throw new SignError("compressed HTTP responses are not supported");
  return r.bytes;
}
export async function materialize(a: Record<string, any>) {
  const inputs = [a.pdf_path, a.pdf_base64, a.pdf_url]
    .map(clean)
    .filter(Boolean);
  if (inputs.length !== 1)
    throw new SignError(
      "Provide exactly one of pdf_path, pdf_base64, or pdf_url",
    );
  let p = path(a.pdf_path),
    bytes: Buffer;
  if (p) {
    if (!existsSync(p)) throw new SignError("PDF not found: " + p, 404);
    const stat = statSync(p);
    if (!stat.isFile()) throw new SignError("PDF not found: " + p, 404);
    if (stat.size > maxPdfBytes()) throw new SignError("PDF too large", 413);
    bytes = readFileSync(p);
  } else if (a.pdf_base64) {
    if (String(a.pdf_base64).length > (maxPdfBytes() * 4) / 3 + 1024)
      throw new SignError("PDF too large", 413);
    bytes = Buffer.from(
      String(a.pdf_base64).replace(/^data:[^,]*,/, ""),
      "base64",
    );
  } else bytes = await fetchPdf(String(a.pdf_url));
  if (bytes.length > maxPdfBytes()) throw new SignError("PDF too large", 413);
  if (bytes.subarray(0, 4).toString() !== "%PDF")
    throw new SignError("document is not a PDF");
  const name = (
    clean(a.document_name) || (p ? basename(p) : "document.pdf")
  ).slice(0, 200);
  if (!p) {
    p = join(
      dataRoot(),
      "inputs",
      randomBytes(8).toString("hex"),
      basename(name)
        .replace(/[^\p{L}\p{N}._-]/gu, "_")
        .slice(0, 80)
        .replace(/^\.+$/, "document") || "document.pdf",
    );
    privateWrite(p, bytes);
  }
  return { path: p, bytes, name };
}
