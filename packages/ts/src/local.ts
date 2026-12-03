import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { inspectPdf, sha256, type Placement } from "./pdf.js";
import { newRequestId, hmacSha256Hex, proofMessageV3 } from "./crypto.js";
import {
  store,
  load,
  readOriginal,
  writeOriginal,
  friendlyName,
  type RequestState,
} from "./store.js";
import { SignError } from "./errors.js";
import {
  planDocument,
  documentBoxes,
  previews,
  stampPlan,
} from "./document.js";
import { renderPagePng, renderPageImage, pageImageChunk } from "./render.js";
import { signingPage, offlineHtml } from "./assets.js";
import { dataRoot, privateWrite, consentText, maxPages } from "./settings.js";
import { envBool, envInt } from "./env.js";
import { decodePng } from "./validation.js";
import { applyResponseObj } from "./sealed.js";
import { fire } from "./notify.js";
import { localSigningDate } from "@gotoquill/engine/pdf";
const servers = new Map<string, Server>(),
  tokens = new Map<string, string>(),
  cache = new Map<string, { page: number; bytes: Buffer }>(),
  busy = new Set<string>();
export const terminal = new Set([
  "completed",
  "declined",
  "expired",
  "cancelled",
]);
export function localRequest(token: string) {
  const rid = tokens.get(token);
  if (!rid) throw new SignError("link not found", 404);
  const d = load(rid);
  if (d.status === "pending" && Date.parse(d.expires_at) < Date.now()) {
    // Polling persists expiry under the same lock as apply/cancel. A view read
    // must not overwrite a response that is currently being applied.
    d.status = "expired";
  }
  return d;
}
function requirePending(d: RequestState) {
  if (d.status !== "pending")
    throw new SignError(`this link is ${d.status}`, 410);
}
export function closeRequest(rid: string) {
  cache.delete(rid);
  const server = servers.get(rid);
  if (server) {
    server.close();
    server.closeIdleConnections();
    servers.delete(rid);
  }
}
export function shutdown() {
  for (const rid of servers.keys()) closeRequest(rid);
}
export async function view(token: string) {
  const d = localRequest(token);
  return {
    status: d.status,
    save_names: [],
    document_name: d.document_name,
    signer_name: d.signer_name,
    message: d.message,
    page_count: d.page_count,
    expires_at: d.expires_at,
    consent_text: d.consent_text,
    original_sha256: d.original_sha256,
    placements: d.placements,
    boxes: await documentBoxes(readOriginal(d.request_id), d.placements),
    show_footer: envBool("SHOW_FOOTER", true),
    return_to: d.return_to,
  };
}
export async function pageChunk(
  token: string,
  page: number,
  offset = 0,
  length = 48 * 1024,
) {
  const d = localRequest(token);
  requirePending(d);
  let c = cache.get(d.request_id);
  if (c?.page !== page) {
    c = {
      page,
      bytes: await renderPageImage(readOriginal(d.request_id), page),
    };
    cache.set(d.request_id, c);
  }
  return pageImageChunk(c.bytes, page, offset, length);
}
export async function submit(token: string, a: any, includePdf = false) {
  const d = localRequest(token);
  requirePending(d);
  if (busy.has(d.request_id))
    throw new SignError("request is being submitted", 409);
  busy.add(d.request_id);
  try {
    if (!["sign", "decline"].includes(a.decision))
      throw new SignError("decision must be 'sign' or 'decline'");
    if (a.decision === "sign") {
      if (a.consent !== true)
        throw new SignError("consent is required to sign");
      if (a.use_saved || a.save_as)
        throw new SignError(
          "saved signatures require local owner access; shared signing views cannot access the vault",
          403,
        );
      await decodePng(a.signature_png_base64);
      if (a.initials_png_base64) await decodePng(a.initials_png_base64);
      if (a.date_format != null || a.date_text != null) {
        if (!a.date_format || !a.date_text)
          throw new SignError(
            "date must be numeric and use DD/MM/YYYY, MM/DD/YYYY or YYYY-MM-DD",
          );
        localSigningDate(new Date(), {
          date_format: a.date_format,
          date_text: a.date_text,
        });
      }
    }
    const resp: any = {
      ...a,
      type: "gotoquill-response",
      version: 1,
      request_id: d.request_id,
      original_sha256: d.original_sha256,
      signature_png: a.signature_png_base64,
      client_timestamp: new Date().toISOString().replace(/\.\d+Z/, "Z"),
      consent_text: d.consent_text,
      proof_version: 3,
    };
    resp.method = a.method === "typed" ? "typed" : "drawn";
    resp.proof = hmacSha256Hex(
      Buffer.from(d.key, "hex"),
      proofMessageV3(
        d.request_id,
        d.original_sha256,
        a.decision === "sign"
          ? sha256(await decodePng(resp.signature_png))
          : "",
        a.initials_png_base64
          ? sha256(await decodePng(a.initials_png_base64))
          : "",
        resp,
        [],
        d.consent_text,
      ),
    );
    const result = await applyResponseObj(d.request_id, resp);
    if (result.status === "completed") {
      const state = load(d.request_id);
      state.audit = {
        ...state.audit,
        method: resp.method,
        signature_source: "newly " + resp.method,
        saved_signature_reused: false,
        saved_for_next_time: false,
      };
      store(state);
      privateWrite(state.audit_path!, JSON.stringify(state.audit, null, 2));
    }
    // Trigger hooks at submission, including CLI-served pages without an MCP watcher.
    // Hook delivery is claimed synchronously and runs in the background, so the UI
    // does not wait for a command or webhook to finish.
    const status = await enrichStatus({ ...result, audit: load(d.request_id).audit });
    void fire(status).catch(() => {});
    const out: any = {
      status: a.decision === "sign" ? "signed" : "declined",
      request_id: d.request_id,
    };
    if (includePdf && a.decision === "sign")
      out.signed_pdf_base64 = readFileSync(d.output_path!).toString("base64");
    setTimeout(() => closeRequest(d.request_id), 500).unref();
    return out;
  } finally {
    busy.delete(d.request_id);
  }
}
export function deleteSaved(token: string) {
  localRequest(token);
  throw new SignError(
    "saved signatures require local owner access; shared signing views cannot access the vault",
    403,
  );
}
async function serve(rid: string, token: string) {
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const json = (value: any, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const host = (req.headers.host || "").split(":")[0];
      if (!["127.0.0.1", "localhost"].includes(host))
        throw new SignError("forbidden host", 403);
      if (
        req.headers.origin &&
        !["http://" + req.headers.host, "https://" + req.headers.host].includes(
          req.headers.origin,
        )
      )
        throw new SignError("forbidden origin", 403);
      const route = req.url?.split("?")[0];
      if (route === "/healthz") return json({ ok: true, version: "0.4.2" });
      if (!route?.startsWith("/s/" + token))
        throw new SignError("link not found", 404);
      const suffix = route.slice(("/s/" + token).length);
      if (req.method === "GET" && suffix === "") {
        res.setHeader("Content-Type", "text/html");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'self'",
        );
        return res.end(signingPage());
      }
      if (req.method === "GET" && suffix === "/info")
        return json(await view(token));
      const page = suffix.match(/^\/page\/(\d+)\.png$/);
      if (req.method === "GET" && page) {
        const d = localRequest(token);
        requirePending(d);
        res.setHeader("Content-Type", "image/png");
        return res.end(await renderPagePng(readOriginal(rid), Number(page[1])));
      }
      if (req.method === "POST") {
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const c of req) {
          size += c.length;
          if (size > 4 * 1024 * 1024)
            throw new SignError("request too large", 413);
          chunks.push(c);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString());
        if (suffix === "/submit") return json(await submit(token, body, true));
        if (suffix === "/saved/delete") return json(deleteSaved(token));
      }
      throw new SignError("not found", 404);
    } catch (e) {
      json(
        { error: (e as Error).message },
        e instanceof SignError ? e.code : 400,
      );
    }
  });
  await new Promise<void>((yes, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", yes);
  });
  servers.set(rid, server);
  return `http://127.0.0.1:${(server.address() as any).port}/s/${token}`;
}
export async function createLocal(
  pdf: { path: string; bytes: Buffer; name: string },
  a: any,
  inChat: boolean,
) {
  const info = await inspectPdf(pdf.bytes, maxPages()),
    plan = await planDocument(pdf.bytes, a),
    file = a.delivery === "file";
  const ttl =
      a.expires_in_minutes || (file ? 10080 : envInt("TTL_MINUTES", 30)),
    limit = file ? 43200 : envInt("MAX_TTL_MINUTES", 1440);
  if (ttl < 1 || ttl > limit)
    throw new SignError(`expires_in_minutes must be 1..${limit}`);
  const rid = newRequestId(),
    nice = friendlyName(pdf.name),
    output =
      a.output_path ||
      join(
        dirname(pdf.path),
        basename(pdf.path)
          .replace(/\.pdf$/i, "")
          .replaceAll("_", " ")
          .trim() + " - signed.pdf",
      );
  const d: RequestState = {
    request_id: rid,
    status: "pending",
    delivery: file ? "file via chat" : "local page",
    created_at: new Date().toISOString().replace(/\.\d+Z/, "Z"),
    expires_at: new Date(Date.now() + ttl * 60000)
      .toISOString()
      .replace(/\.\d+Z/, "Z"),
    document_name: pdf.name,
    friendly_name: nice,
    signer_name: a.signer_name || null,
    message: a.message || null,
    placements: plan.placements,
    placement_info: plan.placement_info,
    page_count: info.page_count,
    original_sha256: sha256(pdf.bytes),
    consent_text: consentText(),
    key: randomBytes(32).toString("hex"),
    pdf_path: pdf.path,
    output_path: output,
    audit_path: output.replace(/\.pdf$/i, "") + ".audit.json",
    return_to: a.return_to,
  };
  store(d);
  writeOriginal(rid, pdf.bytes);
  const result: any = {
    request_id: rid,
    status: "pending",
    expires_at: d.expires_at,
    output_path: d.output_path,
    audit_path: d.audit_path,
    placements: d.placements,
    placement_info: d.placement_info,
    document_sha256: d.original_sha256,
    ...(await previews(pdf.bytes, d.placements, rid)),
  };
  Object.assign(d, {
    preview_png_path: result.preview_png_path,
    preview_png_paths: result.preview_png_paths,
  });
  store(d);
  if (file) {
    const data: any = {
      ...Object.fromEntries(
        [
          "request_id",
          "document_name",
          "signer_name",
          "message",
          "page_count",
          "original_sha256",
          "consent_text",
          "created_at",
          "expires_at",
          "return_to",
          "key",
        ].map((k) => [k, d[k]]),
      ),
      version: 1,
      response_name: nice + " signature",
      signed_pdf_name: nice + " signed.pdf",
      boxes: await documentBoxes(pdf.bytes, d.placements),
      pdf_base64: pdf.bytes.toString("base64"),
      stamp_plan: await stampPlan(pdf.bytes, d.placements),
    };
    const path = a.html_path || join(dirname(pdf.path), nice + " - sign.html"),
      html = offlineHtml(data);
    privateWrite(path, html);
    d.html_path = path;
    store(d);
    Object.assign(result, {
      delivery: "file via chat",
      html_path: path,
      html_bytes: Buffer.byteLength(html),
      next: `Send the user the file '${basename(path)}' (attach it in the chat). They review and sign, then send back '${nice} signature.gotoquill'. Call apply_signature_response with that receipt.`,
    });
  } else {
    const token = randomBytes(32).toString("base64url");
    tokens.set(token, rid);
    const link = await serve(rid, token);
    d.sign_url = link;
    store(d);
    setTimeout(() => closeRequest(rid), ttl * 60000 + 1000).unref();
    Object.assign(result, {
      sign_token: token,
      sign_url: link,
      local_url: link,
      share_link: false,
      browser_opened: false,
      shown_in_chat: inChat,
      next: inChat
        ? `Tell the user to sign in the panel. Then call wait_for_signature(request_id='${rid}') in this same turn; repeat while pending and return the signed PDF when completed. A chat message may arrive after signing or declining. Polling remains available.`
        : `Tell the user to sign at ${link}. Then call wait_for_signature(request_id='${rid}') in this same turn.`,
    });
  }
  return result;
}
export async function enrichStatus(st: any) {
  if (st.status === "completed") {
    let d = load(st.request_id);
    if (!d.signed_preview_png_path) {
      const preview = await previews(
        readFileSync(d.output_path!), d.placements, d.request_id, true,
      );
      // Submission may enrich the audit while rendering yields. Merge into the
      // current state so a concurrent poll cannot restore an older audit.
      d = load(st.request_id);
      Object.assign(d, preview);
      store(d);
    }
    Object.assign(st, {
      signed_preview_png_path: d.signed_preview_png_path,
      signed_preview_png_paths: d.signed_preview_png_paths,
      signed_pdf_path: d.output_path,
      audit: d.audit,
    });
  }
  const d = load(st.request_id);
  for (const key of ["preview_png_path", "preview_png_paths", "html_path", "placement_info"])
    if (d[key] !== undefined) st[key] = d[key];
  st.page_running = servers.has(st.request_id);
  return st;
}
