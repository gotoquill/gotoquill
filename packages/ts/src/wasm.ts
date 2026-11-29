import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

declare const __GOTOQUILL_WASM__: Record<string, string> | undefined;
const require = createRequire(import.meta.url);

/** Build-time embedded bytes, or installed package bytes for the unbundled CLI. */
export async function wasmBytes(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const data = typeof __GOTOQUILL_WASM__ !== "undefined"
    ? Buffer.from(__GOTOQUILL_WASM__[name], "base64")
    : await readFile(require.resolve(name));
  return new Uint8Array(data);
}
