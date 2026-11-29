/** Local tool dispatch. Runtime work is performed entirely by Node. */
import { readFileSync, statSync } from "node:fs";
import QRCode from "qrcode";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { SignError, errResult } from "./errors.js";
import {
  createSealedRequest,
  sealedStatus,
  applyResponseObj,
  cancel,
} from "./sealed.js";
import { load, store, readOriginal } from "./store.js";
import {
  createLocal,
  enrichStatus,
  view,
  pageChunk,
  submit,
  deleteSaved,
  closeRequest,
} from "./local.js";
import { materialize } from "./input.js";
import { planDocument, previews } from "./document.js";
import { normalizeReturn } from "./returnto.js";
import { sealedHtml } from "./assets.js";
import { privateWrite } from "./settings.js";
import { saveHooks, fire, connect } from "./notify.js";
import { envBool } from "./env.js";
import * as L from "./lenient.js";
export type RequestArgs = Record<string, any>;
let recent: string[] = [];
let creating = 0;
export type ExecutionOptions = {
  signal?: AbortSignal;
  progress?: (elapsed: number, total: number) => Promise<void>;
};
export const context = { ui: false };
async function openBrowser(url: string): Promise<boolean> {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  return new Promise((resolve) => {
    const child = spawn(command, [url], { stdio: "ignore" });
    const finish = (opened: boolean) => { clearTimeout(timer); child.unref(); resolve(opened); };
    const timer = setTimeout(() => finish(false), 2000);
    child.once("error", () => finish(false));
    child.once("exit", (code) => finish(code === 0));
  });
}

function rid(value: unknown) {
  const id = L.requestId(value);
  return L.placeholder(id) && recent.length ? recent.at(-1)! : id;
}
export async function requestSignature(raw: RequestArgs, execution: ExecutionOptions = {}) {
  creating++;
  try {
    return await createRequest(raw, execution);
  } finally {
    creating--;
  }
}
async function createRequest(raw: RequestArgs, execution: ExecutionOptions) {
  const a = { ...raw };
  if (typeof a.spots === "number") a.spots = [a.spots];
  a.delivery = L.delivery(a.delivery, "unset");
  if (a.delivery === "unset") a.delivery = context.ui ? "page" : "link";
  if (L.bool(a.share_link))
    throw new SignError(
      "share_link and tunnel are not supported by the Node Local server. Use delivery=link or file.",
    );
  if (!["page", "file", "link", "link-file"].includes(a.delivery))
    throw new SignError(
      "delivery must be 'link', 'link-file', 'page' or 'file'",
    );
  for (const k of ["add_date", "proof_line"])
    a[k] = L.bool(a[k], k === "proof_line");
  for (const k of ["placements", "spots", "webhook_headers", "webhook_body"])
    a[k] = L.json(a[k]);
  if (a.placements && !Array.isArray(a.placements)) {
    if (typeof a.placements === "object") a.placements = [a.placements];
    else throw new SignError("placements must be a list");
  }
  for (const k of ["signer_name", "document_name", "message"])
    a[k] = L.clean(a[k]);
  a.output_path = L.path(a.output_path, true, false);
  a.html_path = L.path(a.html_path, false, false);
  a.expires_in_minutes =
    a.expires_in_minutes == null
      ? undefined
      : Math.trunc(L.number(a.expires_in_minutes));
  a.return_to = normalizeReturn(a.return_to);
  if (
    a.date_format != null &&
    !["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].includes(a.date_format)
  )
    throw new SignError(
      "date_format must be DD/MM/YYYY, MM/DD/YYYY or YYYY-MM-DD",
    );
  const pdf = await materialize(a);
  let r: any;
  if (["link", "link-file"].includes(a.delivery)) {
    const plan = await planDocument(pdf.bytes, a);
    r = await createSealedRequest({
      pdfPath: pdf.path,
      pdfBytes: pdf.bytes,
      documentName: pdf.name,
      signerName: a.signer_name,
      message: a.message,
      placements: plan.placements,
      dateFormat: a.date_format,
      expiresInMinutes: a.expires_in_minutes,
      outputPath: a.output_path,
      returnTo: a.return_to,
      pageBase: a.page_base,
    });
    const d = load(String(r.request_id));
    d.placement_info = plan.placement_info;
    store(d);
    r.placement_info = plan.placement_info;
    const preview = await previews(pdf.bytes, plan.placements, d.request_id);
    Object.assign(r, preview);
    Object.assign(d, preview);
    store(d);
    // No remote page probing. The self-contained file is usable without a page host.
    if (
      a.delivery === "link-file" ||
      String(r.sign_url).startsWith("https://example.github.io/")
    ) {
      const htmlPath =
        a.html_path ||
        join(dirname(pdf.path), d.friendly_name + " - sign.html");
      privateWrite(htmlPath, sealedHtml(String(r.sign_url).split("#")[1]));
      r.html_path = htmlPath;
      r.delivery += " (sealed file)";
      if (a.delivery === "link") {
        r.sign_url = null;
        r.link_fallback = true;
      }
      r.next = `Send the user this one file: ${htmlPath}. They review and sign in their browser; then call wait_for_signature(request_id='${d.request_id}').`;
      d.html_path = htmlPath;
      store(d);
    }
    if (r.sign_url) {
      const qr = join(dirname(d.output_path!), d.friendly_name + " - QR.png");
      privateWrite(qr, await QRCode.toBuffer(r.sign_url));
      r.qr_png_path = qr;
      // Plain half-block text avoids ANSI escapes overwhelming MCP result limits.
      const matrix = QRCode.create(r.sign_url).modules;
      const pixel = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < matrix.size && y < matrix.size
          ? Number(matrix.get(y, x)) : 0;
      const lines: string[] = [];
      for (let y = -2; y < matrix.size + 2; y += 2) {
        let line = "";
        for (let x = -2; x < matrix.size + 2; x++)
          line += [" ", "▄", "▀", "█"][pixel(x, y) * 2 + pixel(x, y + 1)];
        lines.push(line);
      }
      r.qr_ascii = lines.join("\n");
    }
    r.shown_in_chat = false;
    r.elicited = false;
  } else r = await createLocal(pdf, a, context.ui);
  recent.push(r.request_id);
  saveHooks(r.request_id, a);
  r.resource_uri = "gotoquill://requests/" + r.request_id;
  r.watcher = { mode: "server" };
  r.wait_tool = `wait_for_signature(request_id='${r.request_id}', wait_seconds=600)`;
  if (a.delivery !== "file")
    r.next_call = {
      tool: "wait_for_signature",
      arguments: { request_id: r.request_id },
    };
  if (
    a.delivery === "page" &&
    !context.ui &&
    L.bool(a.open_browser, envBool("OPEN_BROWSER", true))
  ) {
    r.browser_opened = await openBrowser(r.sign_url);
  }
  let wait = L.number(a.wait_seconds);
  if ((a.wait_seconds == null || a.wait_seconds === "") && r.browser_opened && !r.shown_in_chat) {
    wait = L.number(process.env.GOTOQUILL_PAGE_AUTOWAIT ?? process.env.AGENT_SIGN_PAGE_AUTOWAIT, 120);
    if (wait > 0) r.auto_waited = true;
  }
  wait = r.shown_in_chat ? 0 : Math.max(0, Math.min(120, wait));
  if (wait > 0 && a.delivery !== "file") {
    r.final_status = await getSignatureStatus(r.request_id, wait, execution);
    r.status = r.final_status.status;
    r.next = r.final_status.next || r.next;
    if (r.status === "completed") {
      r.signed_pdf_path = r.final_status.signed_pdf_path;
      delete r.next_call;
    }
  }
  return r;
}
async function awaitCreation(execution: ExecutionOptions) {
  for (let i = 0; i < 240; i++) {
    execution.signal?.throwIfAborted();
    if (recent.length || (!creating && i > 8)) return;
    await delay(250, undefined, { signal: execution.signal });
  }
}
export async function getSignatureStatus(id: string, wait = 0, execution: ExecutionOptions = {}) {
  const given = id;
  let resolved = L.requestId(id);
  let note: string | undefined;
  if (L.placeholder(resolved) && !recent.length) await awaitCreation(execution);
  if (L.placeholder(resolved) && recent.length) {
    resolved = recent.at(-1)!;
    note = `request_id ${JSON.stringify(given)} is not a real id; using the latest request from this session, ${resolved}. Next time pass request_id='${resolved}'.`;
  } else if (!resolved) {
    return { error: "request_id is required and no request was made in this session yet", code: 400,
      next: "First call request_signature, then wait_for_signature with the returned request_id." };
  }
  wait = Math.max(0, Math.min(600, L.number(wait)));
  const start = Date.now();
  let st: any;
  try {
    while (true) {
      execution.signal?.throwIfAborted();
      const left = Math.max(0, wait - (Date.now() - start) / 1000);
      st = await sealedStatus(resolved, Math.min(10, left), execution.signal);
      if (st.status !== "pending" || (Date.now() - start) / 1000 >= wait) break;
      await execution.progress?.((Date.now() - start) / 1000, wait);
    }
  } catch (e) {
    if (!(e instanceof SignError) || e.code !== 404) throw e;
    if (!recent.length) await awaitCreation(execution);
    const ids = recent.slice(-5);
    return { ...errResult(e.message, e.code),
      ...(ids.length ? { recent_request_ids: ids,
        next_call: { tool: "wait_for_signature", arguments: { request_id: ids.at(-1) } } } : {}),
      next: ids.length ? `Use request_id='${ids.at(-1)}' returned by request_signature.` : "First call request_signature and use its request_id." };
  }
  st = await enrichStatus(st);
  if (note) st.note = note;
  if (st.status === "pending") {
    st.next_call = { tool: "wait_for_signature", arguments: { request_id: resolved } };
  } else {
    closeRequest(resolved);
    await fire(st);
  }
  return st;
}
export const waitForSignature = (id: string, wait = 600, execution: ExecutionOptions = {}) =>
  getSignatureStatus(id, wait, execution);
export async function cancelRequest(id: string) {
  id = rid(id);
  const result = await cancel(id);
  closeRequest(id);
  await fire(result);
  return result;
}
export function parseResponse(raw: string) {
  if (raw.length > 8 * 1024 * 1024)
    throw new SignError("response too large", 413);
  const match = raw.match(
    /(?:GOTOQUILL1|AGENTSIGN1)([ZJ])\.([A-Za-z0-9_\-\s]+)/,
  );
  let obj: any;
  try {
    if (match) {
      let bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64url");
      if (match[1] === "Z")
        bytes = inflateRawSync(bytes, { maxOutputLength: 8 * 1024 * 1024 });
      obj = JSON.parse(bytes.toString());
    } else
      obj = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
  } catch {
    throw new SignError("not a gotoquill signature response");
  }
  if (
    !obj ||
    typeof obj !== "object" ||
    !["gotoquill-response", "agent-sign-response"].includes(obj.type)
  )
    throw new SignError("not a gotoquill signature response");
  return obj;
}
export async function applySignatureResponse(a: any) {
  const id = rid(a.request_id);
  if (!a.response_obj && Boolean(a.response_path) === Boolean(a.response_text))
    throw new SignError(
      "provide exactly one of response_path or response_text",
    );
  let text = a.response_text;
  if (a.response_path) {
    const p = L.path(a.response_path, false)!;
    if (statSync(p).size > 8 * 1024 * 1024)
      throw new SignError("response file too large", 413);
    text = readFileSync(p, "utf8");
  }
  const result = await applyResponseObj(
    id,
    a.response_obj || parseResponse(text),
    L.path(a.output_path, true, false),
  );
  await enrichStatus(result);
  await fire(result);
  return result;
}
export async function signPdf(a: any, execution: ExecutionOptions = {}) {
  if (L.delivery(a.delivery) === "file")
    throw new SignError("sign_pdf cannot wait for delivery='file'");
  const r = await requestSignature({
    ...a,
    pdf_path: a.pdf_path || a.path || a.file_path,
    delivery: a.delivery === "unset" || !a.delivery ? "page" : a.delivery,
    wait_seconds: 0,
  }, execution);
  if (
    r.shown_in_chat ||
    ["link", "link-file"].includes(L.delivery(a.delivery, "page"))
  )
    return r;
  const st = await waitForSignature(
    r.request_id,
    Math.min(120, L.number(a.wait_seconds, 120)),
    execution,
  );
  return {
    ...r,
    status: st.status,
    final_status: st,
    signed_pdf_path: st.signed_pdf_path,
  };
}
export async function callTool(name: string, a: any = {}, execution: ExecutionOptions = {}) {
  try {
    switch (name) {
      case "request_signature":
        return await requestSignature(a, execution);
      case "sign_pdf":
        return await signPdf(a, execution);
      case "get_signature_status":
        return await getSignatureStatus(a.request_id, L.number(a.wait_seconds), execution);
      case "wait_for_signature":
        return await waitForSignature(
          a.request_id,
          L.number(a.wait_seconds, 600),
          execution,
        );
      case "cancel_request":
        return await cancelRequest(a.request_id);
      case "apply_signature_response":
        return await applySignatureResponse(a);
      case "connect_notifications":
        return await connect(a);
      case "ui_load_document":
        return await view(a.sign_token);
      case "ui_load_page":
        return await pageChunk(a.sign_token, a.page, a.offset, a.length);
      case "ui_submit_signature":
        return await submit(a.sign_token, a);
      case "ui_delete_saved_signature":
        return deleteSaved(a.sign_token);
      default:
        throw new SignError("unknown tool " + name);
    }
  } catch (e) {
    if (execution.signal?.aborted) throw e;
    return {
      ...errResult((e as Error).message, e instanceof SignError ? e.code : 400),
      next: "Fix the argument named in the error and call the same tool again.",
    };
  }
}
export { load as loadRequest };
export const recentRequests = () => [...recent];
