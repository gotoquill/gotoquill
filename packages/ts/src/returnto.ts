import { SignError } from "./errors.js";
export function normalizeReturn(value: unknown): string | null {
  const s = String(value ?? "").trim();
  if (!s) return null;
  if (s.length > 500 || /[\x00-\x1f<>"'`\\]/.test(s))
    throw new SignError("return_to: invalid value");
  const colon = s.indexOf(":"),
    kind = (colon < 0 ? s : s.slice(0, colon)).toLowerCase(),
    arg = colon < 0 ? "" : s.slice(colon + 1);
  const phone = /^\+?[0-9][0-9 ().-]{4,24}$/;
  if (kind === "whatsapp" && !arg.startsWith("//")) {
    if (arg && !phone.test(arg))
      throw new SignError(
        "return_to: whatsapp:<phone number with country code>",
      );
    return "https://wa.me/" + arg.replace(/\D/g, "") + "?text={text}";
  }
  if (kind === "telegram") {
    if (!arg) return "https://t.me/share/url?url=%20&text={text}";
    if (!/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(arg))
      throw new SignError("return_to: telegram:<bot or username>");
    return "https://t.me/" + arg.replace(/^@/, "") + "?text={text}";
  }
  if (kind === "sms" && /^\+?\d*\?&body=\{text\}$/.test(arg)) return s;
  if (kind === "sms" && !arg.startsWith("//")) {
    if (arg && !phone.test(arg))
      throw new SignError("return_to: sms:<phone number>");
    return "sms:" + arg.replace(/[^0-9+]/g, "") + "?&body={text}";
  }
  if (
    s.includes(" ") ||
    ![
      "https",
      "whatsapp",
      "tg",
      "sms",
      "slack",
      "discord",
      "sgnl",
      "fb-messenger",
      "msteams",
      "viber",
      "line",
      "mailto",
      "imessage",
    ].includes(kind)
  )
    throw new SignError("return_to must be an https:// or allowed app link");
  try {
    if (kind === "https" && !new URL(s).hostname) throw Error();
  } catch {
    throw new SignError("return_to: https link needs a host");
  }
  return s;
}
