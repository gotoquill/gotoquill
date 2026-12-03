#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import contract from "./mcp-contract.json" with { type: "json" };
import {
  callTool,
  context,
  recentRequests,
  getSignatureStatus,
} from "./tools.js";
import { signingPage } from "./assets.js";
import { shutdown } from "./local.js";
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export const URL_ELICITATION_TIMEOUT_MS = 90_000;
const terminal = new Set(['completed', 'declined', 'expired', 'cancelled']);
type Result = Record<string, any>;
type Host = Pick<Server, 'getClientCapabilities' | 'elicitInput'>;
export function supportsUrlElicitation(server: Host): boolean {
  return server.getClientCapabilities()?.elicitation?.url !== undefined;
}

/** Acceptance opens a URL. Only stored signing status proves a signature. */
export async function elicitSigningUrl(server: Host, result: Result, options: {
  signal?: AbortSignal;
  requestId?: string | number;
  getStatus: (id: string, signal: AbortSignal) => Promise<Result>;
  onStarted?: (requestId: string, elicitationId: string) => void;
  onTerminal?: (requestId: string) => void;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<Result> {
  if (!supportsUrlElicitation(server) || result.error || result.status !== 'pending'
    || typeof result.sign_url !== 'string' || !/^https?:\/\//.test(result.sign_url)
    || typeof result.request_id !== 'string' || options.signal?.aborted) return result;
  const elicitationId = randomUUID();
  const controller = new AbortController();
  const timeoutMs = Math.min(options.timeoutMs ?? URL_ELICITATION_TIMEOUT_MS, URL_ELICITATION_TIMEOUT_MS);
  let latest = result;
  let stop!: (action: string) => void;
  const stopped = new Promise<string>(resolve => { stop = resolve; });
  const abort = () => stop('cancel');
  options.signal?.addEventListener('abort', abort, {once:true});
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  options.onStarted?.(result.request_id, elicitationId);
  try {
    const poll = (async () => {
      while (!controller.signal.aborted) {
        const status = await options.getStatus(result.request_id, controller.signal);
        if (terminal.has(status.status)) { latest = {...result, ...status}; return 'complete'; }
        await delay(options.pollMs ?? 1000, undefined, {signal:controller.signal});
      }
      return 'cancel';
    })();
    const elicitation = Promise.resolve().then(() => server.elicitInput({
      mode:'url', url:result.sign_url, elicitationId,
      message:'Review the document and sign or decline in the signing page.',
    }, {signal:controller.signal, timeout:timeoutMs, relatedRequestId:options.requestId}))
      .then(reply => reply.action);
    const action = await Promise.race([stopped, poll, elicitation]);
    if (terminal.has(latest.status)) {
      options.onTerminal?.(result.request_id);
      const final: Result = {...latest, elicited:true, elicitation_id:elicitationId};
      final.next = latest.status === 'completed'
        ? 'Signing completed. Continue the conversation and share signed_pdf_path.'
        : 'The signing request has ended. Tell the user its status and stop polling.';
      delete final.next_call;
      delete final.wait_tool;
      return final;
    }
    return {...result, elicited:true, elicitation_id:elicitationId, elicitation_action:action,
      next:'The signing request is still pending. Open sign_url to sign or decline. Call get_signature_status or wait_for_signature with request_id to check again. Opening the URL does not sign the document.'};
  } catch {
    return {...result, elicited:true, elicitation_id:elicitationId,
      next:'The signing request is still pending. Open sign_url and use get_signature_status or wait_for_signature with request_id. The host interaction did not confirm a signature.'};
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
    controller.abort(); // Stops transport and status work, never cancels the signing request.
  }
}

export async function main() {
  const server = new Server(
    { name: "gotoquill", version: "0.4.2" },
    {
      instructions: contract.instructions,
      capabilities: {
        tools: {},
        resources: { subscribe: true },
        prompts: {},
        logging: {},
      },
    },
  );
  const elicitations = new Map<string, string>();
  const completeElicitation = (rid: string) => {
    const id = elicitations.get(rid);
    if (!id) return;
    elicitations.delete(rid);
    void server.createElicitationCompletionNotifier(id)().catch(() => {});
  };
  const watched = new Map<string, string>(),
    subscriptions = new Set<string>();
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: contract.tools as any,
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req, extra) => {
    const caps = server.getClientCapabilities() as any;
    context.ui = [caps?.extensions, caps?.experimental].some(
      (c) => c && Object.hasOwn(c, "io.modelcontextprotocol/ui"),
    );
    const urlMode = req.params.name === 'request_signature' && supportsUrlElicitation(server)
      && req.params.arguments?.delivery !== 'file';
    const args = urlMode ? {...req.params.arguments, wait_seconds:0, open_browser:false} : req.params.arguments || {};
    let r = await callTool(req.params.name, args, {
      signal: extra.signal,
      progress: async (elapsed, total) => {
        const token = req.params._meta?.progressToken;
        if (token !== undefined) await extra.sendNotification({
          method: "notifications/progress",
          params: { progressToken: token, progress: elapsed, total,
            message: `waiting for the signer (${Math.floor(elapsed)}s of ${Math.floor(total)}s)` },
        });
        await server.sendLoggingMessage({ level: "info", logger: "gotoquill",
          data: `gotoquill: request still pending after ${Math.floor(elapsed)}s` });
      },
    });
    if (urlMode) r = await elicitSigningUrl(server, r, {
      signal:extra.signal, requestId:extra.requestId,
      getStatus:(rid, signal) => getSignatureStatus(rid, 0, {signal}),
      onStarted:(rid, id) => { elicitations.set(rid, id); },
      onTerminal:completeElicitation,
    });
    const result: any = {
      content: [{ type: "text", text: JSON.stringify(r) }],
      isError: "error" in r,
    };
    if (!req.params.name.startsWith("ui_")) result.structuredContent = r;
    if (JSON.stringify(result).length >= 120000)
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error:
                "Signing view result is too large. Use delivery='file' for this document.",
              code: 400,
            }),
          },
        ],
        isError: true,
      };
    return result;
  });
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: contract.resources as any,
  }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: [
      {
        uriTemplate: "gotoquill://requests/{request_id}",
        name: "gotoquill request status",
        description: "Live status of a signing request. Updated (notifications/resources/updated) when the human signs, declines, or it expires.",
        mimeType: "application/json",
      },
    ],
  }));
  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    const uri = req.params.uri;
    if (
      ["ui://gotoquill/sign-v2.html", "ui://gotoquill/sign.html"].includes(uri)
    )
      return {
        contents: [
          {
            uri,
            mimeType: "text/html;profile=mcp-app",
            text: signingPage("mcp-app"),
            _meta: contract.resources.find((r) => r.uri === uri)?._meta,
          },
        ],
      };
    if (uri === "gotoquill://help")
      return {
        contents: [{ uri, mimeType: "text/plain", text: contract.help }],
      };
    if (uri.startsWith("gotoquill://requests/"))
      return {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(
              await getSignatureStatus(uri.split("/").at(-1)!),
            ),
          },
        ],
      };
    throw new Error("Resource not found");
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: contract.prompts as any,
  }));
  server.setRequestHandler(GetPromptRequestSchema, async (req) => {
    if (req.params.name !== "try_gotoquill") throw new Error("Unknown prompt");
    return contract.prompt as any;
  });
  server.setRequestHandler(SubscribeRequestSchema, async (req) => {
    subscriptions.add(req.params.uri);
    return {};
  });
  server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
    subscriptions.delete(req.params.uri);
    return {};
  });
  const polling = new Set<string>();
  const watcherAbort = new AbortController();
  const timer = setInterval(() => {
    for (const rid of recentRequests()) {
      const old = watched.get(rid);
      if (polling.has(rid) || (old && old !== "pending")) continue;
      polling.add(rid);
      // Each mailbox has its own poll. A slow relay cannot stall other requests.
      void getSignatureStatus(rid, 0, { signal: watcherAbort.signal }).then(async (r) => {
        if (!r.status || watcherAbort.signal.aborted) return;
        watched.set(rid, String(r.status));
        if (r.status !== "pending") completeElicitation(rid);
        if (r.status !== "pending" && r.status !== old) {
          await server.sendResourceUpdated({ uri: "gotoquill://requests/" + rid });
          await server.sendLoggingMessage({
            level: "notice", logger: "gotoquill",
            data: { request_id: rid, status: r.status, signed_pdf_path: r.signed_pdf_path },
          });
        }
      }).catch(() => {}).finally(() => polling.delete(rid));
    }
  }, 1000);
  timer.unref();
  server.onclose = () => {
    watcherAbort.abort();
    clearInterval(timer);
    shutdown();
  };
  await server.connect(new StdioServerTransport());
  process.once("SIGTERM", () => {
    shutdown();
    process.exit(0);
  });
  process.once("SIGINT", () => {
    shutdown();
    process.exit(0);
  });
}
