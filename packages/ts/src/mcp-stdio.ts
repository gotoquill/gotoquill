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
export async function main() {
  const server = new Server(
    { name: "gotoquill", version: "0.4.0" },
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
    const r = await callTool(req.params.name, req.params.arguments || {}, {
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
