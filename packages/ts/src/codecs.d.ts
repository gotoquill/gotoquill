declare module "@jsquash/webp/codec/enc/webp_enc.js" {
  export default function init(options: { wasmBinary: Uint8Array; noInitialRun: boolean }): Promise<{
    encode(data: Uint8Array, width: number, height: number, options: unknown): Uint8Array | null;
  }>;
}
