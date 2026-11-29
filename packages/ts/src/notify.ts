import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  unlinkSync,
  copyFileSync,
  lstatSync,
  chmodSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { createHmac, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { configDir, privateWrite, expand } from "./settings.js";
import { loadPrivate, storePrivate } from "./vault.js";
import { SignError } from "./errors.js";
import * as L from "./lenient.js";
const targetPath = () => join(configDir(), "notify-targets.json");
const load = () => loadPrivate(targetPath(), "store", "notify-targets-key");
const save = (v: any) =>
  storePrivate(targetPath(), "store", "notify-targets-key", v);
function ensure() {
  const d = load();
  if (!d.secret) {
    d.secret = randomBytes(32).toString("base64url");
    save(d);
  }
  d.targets ??= [];
  return d;
}
export function headers(value: any) {
  if (value != null && (typeof value !== "object" || Array.isArray(value)))
    throw new SignError("headers must be a JSON object");
  const out: any = {};
  for (const [k, v] of Object.entries(value || {})) {
    if (
      !/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(k) ||
      [
        "content-type",
        "content-length",
        "host",
        "x-gotoquill-signature",
        "x-gotoquill-timestamp",
      ].includes(k.toLowerCase()) ||
      /[\r\n\0]/.test(String(v))
    )
      throw new SignError("header name or value not allowed");
    if (
      String(v).startsWith("env:") &&
      !/^env:[A-Za-z_][A-Za-z0-9_]{0,100}$/.test(String(v))
    )
      throw new SignError("env:VAR needs a valid variable name");
    out[k] = String(v);
  }
  return out;
}
function url(u: string) {
  u = String(u || "").trim();
  if (!/^https?:\/\/[^\s/]+/i.test(u))
    throw new SignError("webhook must be an http(s) URL");
  return u;
}
function bodyTemplate(value: any) {
  if (value == null || value === "") return undefined;
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch { throw new SignError("body template must be JSON"); }
  }
  if (value == null || typeof value !== "object")
    throw new SignError("body template must be a JSON object or array");
  return value;
}
function publicTarget(t: any) {
  const out: any = Object.fromEntries(
    [
      "id",
      "kind",
      "added_at",
      "config_path",
      "action",
      "bot_token_env",
      "chat_id",
    ]
      .filter((k) => t[k] != null)
      .map((k) => [k, t[k]]),
  );
  if (t.url) out.url = new URL(t.url).origin + "/…";
  if (t.headers)
    out.headers = Object.fromEntries(
      Object.entries(t.headers).map(([k, v]) => [
        k,
        String(v).startsWith("env:") ? v : "***",
      ]),
    );
  if (t.token) out.token = "***";
  return out;
}
function add(t: any) {
  const d = ensure();
  t.id = String(t.id || t.kind)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .slice(0, 40);
  t.added_at = new Date().toISOString();
  d.targets = d.targets.filter((a: any) => a.id !== t.id);
  d.targets.push(t);
  save(d);
  return t;
}
function render(template: any, st: any): any {
  if (template == null) return st;
  const ctx = {
    ...st,
    message:
      st.status === "completed"
        ? `gotoquill: ${st.document_name || "the document"} was signed. Signed PDF: ${st.signed_pdf_path}. Send the signed file back to the signer in the chat now.`
        : `gotoquill: request ${st.request_id} is ${st.status}.`,
  };
  const walk = (x: any): any =>
    typeof x === "string"
      ? x.trim() === "{{status_json}}"
        ? st
        : x.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => ctx[k] ?? m)
      : Array.isArray(x)
        ? x.map(walk)
        : x && typeof x === "object"
          ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]))
          : x;
  return walk(template);
}
/** User-configured notification target. Errors never contain URL paths or headers. */
async function deliver(t: any, st: any) {
  try {
    let dest = t.url,
      body = render(t.body, st),
      h: any = headers(t.headers);
    for (const k of Object.keys(h))
      if (h[k].startsWith("env:")) h[k] = process.env[h[k].slice(4)] || "";
    if (t.token) h.Authorization = "Bearer " + t.token;
    if (t.kind === "telegram") {
      const token = process.env[t.bot_token_env];
      if (!token)
        return {
          id: t.id,
          ok: false,
          error: "notification token environment variable is not set",
        };
      dest = "https://api.telegram.org/bot" + token + "/sendMessage";
      body = { chat_id: t.chat_id, text: render("{{message}}", st) };
    }
    const payload = JSON.stringify(body),
      stamp = String(Math.floor(Date.now() / 1000));
    h["Content-Type"] = "application/json";
    h["X-Gotoquill-Timestamp"] = stamp;
    h["X-Gotoquill-Signature"] =
      "sha256=" +
      createHmac("sha256", ensure().secret)
        .update(stamp + "." + payload)
        .digest("hex");
    const r = await fetch(dest, {
      method: "POST",
      headers: h,
      body: payload,
      signal: AbortSignal.timeout(10000),
    });
    return { id: t.id, kind: t.kind, ok: r.ok, http_status: r.status };
  } catch {
    return {
      id: t.id,
      kind: t.kind,
      ok: false,
      error: "notification delivery failed",
    };
  }
}
export async function connect(a: any = {}) {
  const action = a.action || "connect";
  if (action === "status") {
    const out: any = { path: targetPath(), exists: existsSync(targetPath()), targets: [] };
    if (out.exists) {
      try {
        const d = load();
        out.targets = (d.targets || []).map(publicTarget);
        out.hmac_secret = d.secret ? "set" : "not set";
        out.encrypted = !!JSON.parse(readFileSync(targetPath(), "utf8")).encrypted;
      } catch { out.error = "cannot read notification targets"; }
    }
    return out;
  }
  const d = load();
  d.targets ??= [];
  if (action === "remove") {
    const removed = d.targets
      .filter(
        (t: any) =>
          !a.target_id || a.target_id === "all" || t.id === a.target_id,
      )
      .map((t: any) => t.id);
    d.targets = d.targets.filter((t: any) => !removed.includes(t.id));
    if (!a.target_id || a.target_id === "all") {
      if (existsSync(targetPath())) unlinkSync(targetPath());
    }
    else save(d);
    return { removed };
  }
  if (action === "test") {
    const tests = await Promise.all(
      d.targets.map((t: any) =>
        deliver(t, {
          status: "test",
          event: "test",
          request_id: "req_testping",
        }),
      ),
    );
    return { ok: !!tests.length && tests.every((t) => t.ok), tests };
  }
  if (action !== "connect")
    throw new SignError("action must be connect, status, test or remove");
  const configured: any[] = [],
    out: any = { ok: true, configured: [], tests: [], notes: [] };
  if (a.webhook_url)
    configured.push(
      add({
        id: a.name || "webhook",
        kind: "webhook",
        url: url(a.webhook_url),
        headers: headers(L.json(a.headers)),
        body: bodyTemplate(a.body_template),
      }),
    );
  if (a.telegram_bot_token_env || a.chat_id) {
    if (
      !/^[A-Za-z_][A-Za-z0-9_]*$/.test(a.telegram_bot_token_env || "") ||
      !/^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(a.chat_id || "")
    )
      throw new SignError("telegram needs bot_token_env and chat_id");
    configured.push(
      add({
        id: a.name || "telegram",
        kind: "telegram",
        bot_token_env: a.telegram_bot_token_env,
        chat_id: a.chat_id,
      }),
    );
  }
  const oc = expand(
    a.openclaw_config ||
      process.env.OPENCLAW_CONFIG_PATH ||
      join(
        process.env.OPENCLAW_STATE_DIR ||
          join(process.env.OPENCLAW_HOME || homedir(), ".openclaw"),
        "openclaw.json",
      ),
  );
  if (
    L.bool(
      a.openclaw,
      a.openclaw == null && existsSync(oc) && !configured.length,
    )
  ) {
    if (existsSync(oc) && lstatSync(oc).isSymbolicLink())
      throw new SignError("OpenClaw config is a symlink");
    let old: any;
    try {
      old = existsSync(oc) ? JSON.parse(readFileSync(oc, "utf8")) : {};
    } catch {
      return {
        ok: false,
        error: "openclaw.json is JSON5 (comments etc.); not editing it",
      };
    }
    const cfg = structuredClone(old);
    cfg.hooks ??= {};
    const h = cfg.hooks;
    h.enabled = true;
    h.path ??= "/hooks";
    h.token =
      typeof h.token === "string" && h.token && !h.token.startsWith("${")
        ? h.token
        : randomBytes(32).toString("base64url");
    const action = a.openclaw_action || "wake";
    if (!["wake", "agent"].includes(action))
      throw new SignError("openclaw action must be wake or agent");
    const m: any = {
      id: "gotoquill",
      match: { path: "gotoquill", source: "gotoquill" },
      action,
      name: "gotoquill",
      wakeMode: "now",
      ...(action === "wake"
        ? { textTemplate: "{{message}}" }
        : {
            sessionKey: "hook:gotoquill",
            sessionMode: "persistent",
            messageTemplate: "{{message}}",
            deliver: true,
            channel: "last",
          }),
    };
    if (a.openclaw_agent) m.agentId = a.openclaw_agent;
    h.mappings = [
      m,
      ...(h.mappings || []).filter((m: any) => m.id !== "gotoquill"),
    ];
    const changed = JSON.stringify(old) !== JSON.stringify(cfg),
      masked = structuredClone(cfg);
    masked.hooks.token = "***";
    out.openclaw = {
      config_path: oc,
      changed: false,
      plan: JSON.stringify(masked, null, 2),
    };
    if (changed && existsSync(oc) && !L.bool(a.yes)) {
      out.ok = false;
      out.openclaw.needs_confirmation = true;
      out.openclaw.next = "Review the plan (token masked). Re-run with --yes (MCP: yes=true) to apply; a backup is made.";
    } else {
      if (changed) {
        if (existsSync(oc)) {
          const backup = oc + ".gotoquill-backup-" + Date.now();
          copyFileSync(oc, backup);
          chmodSync(backup, 0o600);
          out.openclaw.backup = backup;
        }
        privateWrite(oc, JSON.stringify(cfg, null, 2));
      }
      out.openclaw.changed = changed;
      out.openclaw.ok = true;
      configured.push(
        add({
          id: "openclaw",
          kind: "openclaw",
          token: h.token,
          url:
            (a.openclaw_url ? url(a.openclaw_url) : undefined) ||
            `http://127.0.0.1:${process.env.OPENCLAW_GATEWAY_PORT || cfg.gateway?.port || 18789}/${h.path.replace(/^\/+|\/+$/g, "")}/gotoquill`,
          config_path: oc,
          action,
          body: {
            source: "gotoquill",
            message: "{{message}}",
            request_id: "{{request_id}}",
            status: "{{status}}",
            signed_pdf_path: "{{signed_pdf_path}}",
          },
        }),
      );
    }
  }
  if (!configured.length && !out.openclaw)
    return {
      ok: false,
      configured: [],
      tests: [],
      notes: [],
      error:
        "No supported host detected and nothing given. Use --webhook URL or --openclaw.",
    };
  out.configured = configured.map(publicTarget);
  if (L.bool(a.test, true)) {
    out.tests = await Promise.all(
      configured.map((t) =>
        deliver(t, {
          status: "test",
          event: "test",
          request_id: "req_testping",
        }),
      ),
    );
    if (out.tests.some((t: any) => !t.ok)) out.ok = false;
  }
  return out;
}
const hookPath = (rid: string) => {
  if (!/^req_[0-9a-f]{16}$/.test(rid)) throw new SignError("bad request_id");
  return join(configDir(), "notify", rid);
};
export function saveHooks(rid: string, a: any) {
  const h: any = {};
  if (a.on_complete_command) h.command = a.on_complete_command;
  if (a.on_complete_webhook) {
    h.webhook = url(a.on_complete_webhook);
    h.webhook_headers = headers(L.json(a.webhook_headers));
    h.webhook_body = bodyTemplate(a.webhook_body);
  } else if (a.webhook_headers || a.webhook_body)
    throw new SignError(
      "webhook_headers / webhook_body need on_complete_webhook",
    );
  if (!Object.keys(h).length)
    h.saved_targets = (load().targets || []).map((t: any) => t.id);
  if (h.command || h.webhook || h.saved_targets?.length)
    privateWrite(join(hookPath(rid), "hooks.json"), JSON.stringify(h));
}
export async function fire(st: any) {
  if (!["completed", "declined", "expired", "cancelled"].includes(st.status))
    return;
  const dir = hookPath(st.request_id),
    file = join(dir, "hooks.json");
  if (!existsSync(file)) return;
  try {
    writeFileSync(
      join(dir, "fired.json"),
      JSON.stringify({ status: st.status, at: Date.now() / 1000 }),
      { flag: "wx", mode: 0o600 },
    );
  } catch {
    return;
  }
  const h = JSON.parse(readFileSync(file, "utf8")),
    log: any = {};
  if (h.command)
    log.command = await new Promise((resolve) => {
      const vars: any = {
        REQUEST_ID: st.request_id,
        STATUS: st.status,
        SIGNED_PDF: st.signed_pdf_path || "",
        PREVIEW_PNG: st.signed_preview_png_path || "",
        AUDIT: st.audit_path || "",
        NEXT: st.next || "",
      };
      const env = { ...process.env };
      for (const [k, v] of Object.entries(vars))
        for (const prefix of ["GOTOQUILL_", "AGENT_SIGN_"])
          env[prefix + k] = String(v);
      const c = spawn(h.command, {
        shell: true,
        env,
        stdio: ["pipe", "ignore", "ignore"],
      });
      c.stdin.end(JSON.stringify(st));
      const timer = setTimeout(() => c.kill(), 120000);
      c.on("error", () => {
        clearTimeout(timer);
        resolve({ error: "command failed" });
      });
      c.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exit_code: code });
      });
    });
  if (h.webhook)
    log.webhook = await deliver(
      {
        kind: "webhook",
        url: h.webhook,
        headers: h.webhook_headers,
        body: h.webhook_body,
      },
      st,
    );
  if (h.saved_targets)
    log.targets = await Promise.all(
      (load().targets || [])
        .filter((t: any) => h.saved_targets.includes(t.id))
        .map((t: any) => deliver(t, st)),
    );
  privateWrite(join(dir, "result.json"), JSON.stringify(log));
}
