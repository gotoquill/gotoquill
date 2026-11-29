#!/usr/bin/env node
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  callTool,
  requestSignature,
  getSignatureStatus,
  parseResponse,
  applySignatureResponse,
} from "./tools.js";
import { main as mcp } from "./mcp-stdio.js";
import { vaultStatus, vaultDelete } from "./vault.js";
import { materialize } from "./input.js";
import { detectLocalPlacementsWithMeta } from "@gotoquill/engine/placement";
import { shutdown } from "./local.js";
const argv = process.argv.slice(2),
  cmd = argv.shift() || "mcp",
  opts: any = {},
  pos: string[] = [];
const boolean = new Set([
  "http",
  "link",
  "link-file",
  "file-mode",
  "no-wait",
  "no-browser",
  "add-date",
  "no-proof-line",
  "list-spots",
  "share-link",
  "yes",
  "no-test",
  "test",
  "status",
  "openclaw",
  "no-openclaw",
]);
const print = (r: any) =>
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
const exitCode = (r: any) =>
  r.error
    ? 2
    : ((
        {
          completed: 0,
          declined: 3,
          expired: 4,
          cancelled: 5,
          pending: 6,
        } as Record<string, number>
      )[r.status] ?? 0);
const pairs = (values: string[] = [], prefix = "") =>
  Object.fromEntries(
    values.map((s) => {
      const i = s.indexOf("=");
      if (i < 1) throw Error("header needs K=V");
      return [s.slice(0, i), prefix + s.slice(i + 1)];
    }),
  );
try {
  const valued = new Set([
    "output", "spots", "signer-name", "message", "date-format", "expires",
    "on-complete-command", "return-to", "on-complete-webhook", "webhook-header",
    "webhook-body", "webhook", "header", "header-env", "body-template", "name",
    "telegram-bot-token-env", "chat-id", "openclaw-config", "openclaw-url",
    "openclaw-action", "openclaw-agent", "timeout", "wait", "html",
  ]);
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    if (v.startsWith("-")) {
      const k = v === "-o" ? "output" : v.replace(/^--/, "");
      if (!boolean.has(k) && !valued.has(k) && k !== "remove")
        throw Error("Unknown option: " + v);
      if (valued.has(k) && (argv[i + 1] == null || argv[i + 1].startsWith("--")))
        throw Error("Option requires a value: " + v);
      if (boolean.has(k)) opts[k] = true;
      else if (k === "remove")
        opts[k] = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : "all";
      else if (["header", "header-env", "webhook-header"].includes(k))
        (opts[k] ??= []).push(argv[++i]);
      else opts[k] = argv[++i];
    } else pos.push(v);
  }
  for (const key of ["timeout", "wait", "expires"]) {
    if (opts[key] != null && (!String(opts[key]).trim() || !Number.isFinite(Number(opts[key])) ||
        (key === "expires" && !Number.isInteger(Number(opts[key])))))
      throw Error("Invalid numeric option: --" + key);
  }
  if (opts["date-format"] && !["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"].includes(opts["date-format"]))
    throw Error("Invalid --date-format");
  if (cmd === "signature" && (!["show", "delete"].includes(pos[0]) ||
      (opts.name && !["signature", "initials"].includes(opts.name))))
    throw Error("Usage: gotoquill signature show|delete [--name signature|initials]");
  const required = ({sign: 1, wait: 1, status: 1, _watch: 1, apply: 2} as Record<string, number>)[cmd];
  if (required != null && pos.length !== required) throw Error("Invalid arguments for " + cmd);
  if (opts.http || cmd === "tunnel")
    throw Error(
      "HTTP MCP, OAuth and tunnel are not implemented by the Node Local server. Use the Python implementation for those commands.",
    );
  if (cmd === "mcp") await mcp();
  else if (cmd === "signature") {
    if (pos[0] === "delete") print({ deleted: vaultDelete(opts.name) });
    else print(vaultStatus());
  } else if (cmd === "connect") {
    const args: any = Object.fromEntries(
      Object.entries(opts).map(([k, v]) => [k.replaceAll("-", "_"), v]),
    );
    args.action = opts.status
      ? "status"
      : opts.remove
        ? "remove"
        : opts.test
          ? "test"
          : "connect";
    args.target_id = opts.remove;
    args.webhook_url = opts.webhook;
    args.headers = {
      ...pairs(opts.header),
      ...pairs(opts["header-env"], "env:"),
    };
    args.test = !opts["no-test"];
    if (opts["no-openclaw"]) args.openclaw = false;
    const r = await callTool("connect_notifications", args);
    print(r);
    process.exitCode = r.openclaw?.needs_confirmation ? 1 : r.error ? 2 : r.ok === false ? 3 : 0;
  } else if (["status", "wait", "_watch"].includes(cmd)) {
    const timeout = Number(opts.timeout ?? 86400),
      start = Date.now();
    let r: any;
    do {
      r = await getSignatureStatus(
        pos[0],
        cmd === "status"
          ? Number(opts.wait || 0)
          : Math.min(30, Math.max(0, timeout - (Date.now() - start) / 1000)),
      );
      if (cmd === "status" || r.status !== "pending") break;
    } while (Date.now() - start < timeout * 1000);
    if (cmd !== "_watch") print(r);
    process.exitCode = exitCode(r);
  } else if (cmd === "apply") {
    const a: any = { request_id: pos[0], output_path: opts.output };
    if (/(?:GOTOQUILL1|AGENTSIGN1)|^\s*\{/.test(pos[1] || ""))
      a.response_text = pos[1];
    else a.response_path = pos[1];
    const r = await applySignatureResponse(a);
    print(r);
    process.exitCode = exitCode(r);
  } else if (cmd === "sign") {
    const pdf = await materialize({ pdf_path: pos[0] }),
      det = await detectLocalPlacementsWithMeta(pdf.bytes);
    const sigs = det.placements.filter((p) => p.kind !== "date");
    if (opts["list-spots"]) {
      sigs.forEach((p, i) =>
        process.stdout.write(
          `${i + 1}. Page ${p.page}: ${p.role_hint || "unknown"}   ${p.label || ""}\n`,
        ),
      );
    } else {
      if (sigs.length > 1 && !opts.spots)
        throw Error(
          "Multiple signature candidates found. Choose --spots first, last, all or numbers from --list-spots.",
        );
      const a: any = {
        pdf_path: pdf.path,
        delivery: opts["file-mode"]
          ? "file"
          : opts["link-file"]
            ? "link-file"
            : opts.link
              ? "link"
              : "page",
        output_path: opts.output,
        html_path: opts.html,
        signer_name: opts["signer-name"],
        message: opts.message,
        add_date: !!opts["add-date"],
        proof_line: !opts["no-proof-line"],
        date_format: opts["date-format"],
        spots: opts.spots,
        share_link: opts["share-link"],
        expires_in_minutes: opts.expires,
        return_to: opts["return-to"],
        on_complete_command: opts["on-complete-command"],
        on_complete_webhook: opts["on-complete-webhook"],
        webhook_headers: pairs(opts["webhook-header"]),
        webhook_body: opts["webhook-body"],
        open_browser: !opts["no-browser"],
      };
      if (!a.on_complete_webhook) delete a.webhook_headers;
      const r = await requestSignature(a);
      print(r);
      if (opts["no-wait"] && ["link", "link-file"].includes(a.delivery)) {
        const watcher = spawn(
          process.execPath,
          [fileURLToPath(import.meta.url), "_watch", r.request_id],
          { detached: true, stdio: "ignore" },
        );
        watcher.unref();
      }
      if (a.delivery !== "file" && !opts["no-wait"]) {
        const start = Date.now(),
          timeout = Number(opts.timeout ?? 86400);
        let st: any;
        do {
          st = await getSignatureStatus(
            r.request_id,
            Math.min(30, Math.max(0, timeout - (Date.now() - start) / 1000)),
          );
        } while (
          st.status === "pending" &&
          Date.now() - start < timeout * 1000
        );
        print(st);
        process.exitCode = exitCode(st);
        shutdown();
      }
    }
  } else if (cmd === "doctor")
    print({ runtime: "node", version: process.version, local: true });
  else
    throw Error(
      "Usage: gotoquill mcp | sign PDF [--spots all] | status ID | wait ID | apply ID RESPONSE | connect | signature show|delete",
    );
} catch (e) {
  process.stderr.write("gotoquill: " + (e as Error).message + "\n");
  shutdown();
  process.exitCode = 2;
}
