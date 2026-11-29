import { PNG } from "pngjs";
import { SignError } from "./errors.js";
export async function decodePng(value: unknown) {
  const s = String(value || "").replace(/^data:image\/png;base64,/, ""),
    b = Buffer.from(s, "base64");
  if (b.length > 2 * 1024 * 1024)
    throw new SignError("signature image too large");
  if (
    !/^[A-Za-z0-9+/\s]*={0,2}$/.test(s) ||
    b.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
  )
    throw new SignError("signature must be a PNG image");
  try {
    // Bound dimensions before the decoder allocates or inflates any pixels.
    if (b.length < 33 || b.toString("ascii", 12, 16) !== "IHDR") throw Error();
    const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
    if (!width || !height || width * height > 16000000) throw Error();
    const { data } = PNG.sync.read(b, { checkCRC: true });
    let ink = false;
    for (let i = 0; i < data.length; i += 4) {
      // Match compositing on white, including rounding of near-transparent ink.
      for (let c = 0; c < 3; c++)
        ink ||= Math.round((data[i + c] * data[i + 3] + 255 * (255 - data[i + 3])) / 255) < 255;
    }
    if (!ink) throw Error();
  } catch {
    throw new SignError("signature must be a valid PNG with visible ink");
  }
  return b;
}
