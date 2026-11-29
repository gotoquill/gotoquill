/** Python-compatible local vault and Fernet encoding. No image leaves an owner command. */
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { readFileSync, existsSync, unlinkSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { configDir, privateWrite } from "./settings.js";
import { envBool, envGet } from "./env.js";
import { SignError } from "./errors.js";
export function fernetEncrypt(data: string, key: string) {
  const k = Buffer.from(key, "base64url");
  if (k.length !== 32) throw new Error("Invalid vault key");
  const header = Buffer.alloc(25);
  header[0] = 0x80;
  header.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)), 1);
  randomBytes(16).copy(header, 9);
  const cipher = createCipheriv(
    "aes-128-cbc",
    k.subarray(16),
    header.subarray(9),
  );
  const body = Buffer.concat([
    header,
    cipher.update(data, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([
    body,
    createHmac("sha256", k.subarray(0, 16)).update(body).digest(),
  ])
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}
export function fernetDecrypt(token: string, key: string) {
  const k = Buffer.from(key, "base64url"),
    b = Buffer.from(token, "base64url");
  if (k.length !== 32 || b.length < 73 || b[0] !== 0x80)
    throw new Error("Invalid encrypted vault");
  const body = b.subarray(0, -32),
    mac = createHmac("sha256", k.subarray(0, 16)).update(body).digest();
  if (!timingSafeEqual(mac, b.subarray(-32)))
    throw new Error("Invalid encrypted vault");
  const cipher = createDecipheriv(
    "aes-128-cbc",
    k.subarray(16),
    b.subarray(9, 25),
  );
  return Buffer.concat([
    cipher.update(b.subarray(25, -32)),
    cipher.final(),
  ]).toString();
}
export function vaultKey(
  create = false,
  user = "signature-vault-key",
): string | undefined {
  if (envBool("NO_KEYRING")) return;
  // A command adapter can expose an existing platform keychain. It receives get/set,
  // service and username as argv; set receives the key on stdin. Never log its output.
  const adapter = envGet("KEYCHAIN_COMMAND");
  const run = (service: string, write?: string) => {
    const cmd =
      adapter || (process.platform === "darwin" ? "security" : "secret-tool");
    const args = adapter
      ? [write ? "set" : "get", service, user]
      : process.platform === "darwin"
        ? write
          ? [
              "add-generic-password",
              "-U",
              "-s",
              service,
              "-a",
              user,
              "-w",
              write,
            ]
          : ["find-generic-password", "-s", service, "-a", user, "-w"]
        : write
          ? ["store", "--label=Gotoquill", "service", service, "username", user]
          : ["lookup", "service", service, "username", user];
    const r = spawnSync(cmd, args, {
      input: write,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return r.status === 0 ? (r.stdout || "").trim() : undefined;
  };
  let key = run("gotoquill") || run("agent-sign");
  if (!key && create) {
    const candidate = randomBytes(32)
      .toString("base64")
      .replaceAll("+", "-")
      .replaceAll("/", "_");
    if (run("gotoquill", candidate) !== undefined) key = candidate;
  }
  return key;
}
export function loadPrivate(path: string, plain: string, user: string): any {
  if (!existsSync(path)) return {};
  const d = JSON.parse(readFileSync(path, "utf8"));
  if (!d.encrypted) return d[plain] || {};
  const key = vaultKey(false, user);
  if (!key)
    throw new SignError(
      "saved signatures are encrypted but the OS keychain key is not available",
    );
  try {
    return JSON.parse(fernetDecrypt(d.data, key));
  } catch {
    throw new SignError(
      "could not decrypt saved signatures (keychain key changed?)",
    );
  }
}
export function storePrivate(
  path: string,
  plain: string,
  user: string,
  value: any,
) {
  const key = vaultKey(true, user);
  privateWrite(
    path,
    JSON.stringify(
      key
        ? {
            version: 1,
            encrypted: true,
            key_location: `OS keychain (gotoquill/${user})`,
            data: fernetEncrypt(JSON.stringify(value), key),
          }
        : {
            version: 1,
            encrypted: false,
            note: "Plain local file (no OS keychain found). Protected only by file permissions 0600.",
            [plain]: value,
          },
      null,
      1,
    ),
  );
}
const vaultPath = () => join(configDir(), "signatures.json");
export function vaultLoad() {
  return loadPrivate(vaultPath(), "signatures", "signature-vault-key");
}
export function vaultSave(
  name: string,
  png: Buffer,
  method: string,
  signer_name: string | null,
) {
  if (!["signature", "initials"].includes(name))
    throw new SignError("invalid saved signature name");
  const d = vaultLoad();
  d[name] = {
    png: png.toString("base64"),
    method,
    signer_name,
    saved_at: new Date().toISOString().replace(/\.\d+Z/, "Z"),
  };
  storePrivate(vaultPath(), "signatures", "signature-vault-key", d);
  return metadata(name, d[name]);
}
function metadata(name: string, s: any) {
  return {
    name,
    method: s.method,
    signer_name: s.signer_name,
    saved_at: s.saved_at,
    image_bytes: Buffer.from(s.png || "", "base64").length,
  };
}
export function vaultDelete(name?: string) {
  let d: Record<string, any>;
  try {
    d = vaultLoad();
  } catch {
    const existed = existsSync(vaultPath());
    if (existed) unlinkSync(vaultPath());
    return existed ? ["(unreadable file)"] : [];
  }
  const names = name ? (name in d ? [name] : []) : Object.keys(d);
  for (const n of names) delete d[n];
  if (Object.keys(d).length)
    storePrivate(vaultPath(), "signatures", "signature-vault-key", d);
  else if (existsSync(vaultPath())) unlinkSync(vaultPath());
  return names;
}
export function vaultStatus() {
  const p = vaultPath();
  const out: any = {
    path: p,
    exists: existsSync(p),
    keychain: { available: !!vaultKey(), backend: null },
    signatures: [],
  };
  if (out.exists) {
    out.permissions = "0o" + (statSync(p).mode & 0o777).toString(8);
    try {
      out.encrypted = !!JSON.parse(readFileSync(p, "utf8")).encrypted;
      out.signatures = Object.entries(vaultLoad()).map(([name, s]) =>
        metadata(name, s),
      );
    } catch (e) {
      out.error = (e as Error).message;
    }
  }
  return out;
}
