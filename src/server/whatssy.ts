// Whatssy (whatssy.com) as the WhatsApp provider: createWhatssyProvider({ apiKey }) implements WaProvider (provider.ts) with
// Whatssy's MCP tools (list_conversations, get_messages, send_message, send_template, send_reaction, list_templates,
// create_template, get_account, get_message_status) and its REST API for what the MCP has no tool for (delete a template,
// refresh every template's review status, trigger a flow). No key = not connected: nothing is sent and the admin sees
// "not connected".
//
// The provider below imports nothing from the engine (only types), so it can be used by itself. The chat functions that used
// to live in this file are in chats.ts; they are re-exported at the bottom so existing imports from "./whatssy" keep working.
import { WaRefused, type WaProvider } from "./provider";

export type WhatssyOptions = {
  /** The API key, or a function that returns it (per tenant, or read late from the environment). "" = not connected. */
  apiKey: string | ((tenantId?: string) => string);
  /** Default "https://whatssy.com". */
  baseUrl?: string;
  /** Per call, in milliseconds. Default 20 000. */
  timeoutMs?: number;
  /** Replace fetch (tests, a proxy). */
  fetch?: typeof fetch;
};

export function createWhatssyProvider(opts: WhatssyOptions): WaProvider {
  const base = (opts.baseUrl ?? "https://whatssy.com").replace(/\/$/, ""), timeout = opts.timeoutMs ?? 20_000;
  const key = (tenantId?: string) => (typeof opts.apiKey === "function" ? opts.apiKey(tenantId) : opts.apiKey) ?? "";
  const call = (url: string, init: RequestInit) => (opts.fetch ?? fetch)(url, { ...init, signal: AbortSignal.timeout(timeout) });

  /** One MCP tool call → its JSON result. Throws WaRefused with Whatssy's own message when it says no. */
  async function tool<T>(name: string, args: Record<string, unknown>, tenantId?: string): Promise<T> {
    const r = await call(`${base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key(tenantId)}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const j = (await r.json().catch(() => null)) as { result?: { isError?: boolean; content?: { text?: string }[]; structuredContent?: unknown }; error?: { message?: string } } | null;
    const text = j?.result?.content?.[0]?.text ?? "";
    if (!r.ok || !j?.result || j.result.isError) throw new WaRefused(j?.error?.message || text.slice(0, 200) || `Whatssy answered ${r.status}`, r.status);
    try { return JSON.parse(text) as T; } catch { return (j.result.structuredContent ?? text) as T; }
  }
  /** One REST call. `path` starts with /api/. */
  async function rest<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body: Record<string, unknown> | undefined, tenantId?: string): Promise<T> {
    if (!/^\/api\/[a-z0-9/_-]+$/i.test(path)) throw new Error("Bad Whatssy path");
    const r = await call(`${base}${path}`, {
      method, headers: { Authorization: `Bearer ${key(tenantId)}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) {
      const text = await r.text().catch(() => "");
      let said: string | undefined;
      try { said = (JSON.parse(text) as { error?: string }).error; } catch { /* not JSON: the text itself is the answer */ }
      throw new WaRefused(said || text.slice(0, 200) || `Whatssy answered ${r.status}`, r.status);
    }
    return ((await r.json().catch(() => null)) ?? {}) as T;
  }

  return {
    name: "Whatssy",
    connected: (tenantId) => !!key(tenantId),
    listConversations: (args, tenantId) => tool("list_conversations", args, tenantId),
    getMessages: (args, tenantId) => tool("get_messages", args, tenantId),
    sendMessage: (args, tenantId) => tool("send_message", args, tenantId),
    sendTemplate: (args, tenantId) => tool("send_template", args, tenantId),
    sendReaction: (args, tenantId) => tool("send_reaction", args, tenantId),
    listTemplates: (args, tenantId) => tool("list_templates", args, tenantId),
    createTemplate: (payload, tenantId) => tool("create_template", payload, tenantId),
    deleteTemplate: async (id, tenantId) => { await rest("DELETE", `/api/templates/${id}`, undefined, tenantId); },
    refreshTemplates: async (tenantId) => { await rest("POST", "/api/templates/refresh", undefined, tenantId); },
    getAccount: (tenantId) => tool("get_account", {}, tenantId),
    getMessageStatus: (args, tenantId) => tool("get_message_status", args, tenantId),
    // Whatssy's own Welcome flow, or the one named by `flow`.
    triggerFlow: ({ to, flow, name, ...more }, tenantId) => rest("POST", "/api/flows/trigger", { to, ...(name ? { name } : {}), ...(flow ? { flow_id: flow } : {}), ...more }, tenantId),
  };
}

// The chats, the stop list and the welcome (provider-neutral: they call whichever provider the host gave).
export * from "./chats";
