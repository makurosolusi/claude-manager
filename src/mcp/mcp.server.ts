import pkg from "../../package.json" with { type: "json" };
import type { McpRelay } from "./mcp.relay.ts";

// Minimal MCP server over stdio: JSON-RPC 2.0, one message per line (spec 2025-06-18, basic/transports#stdio:
// "Messages are delimited by newlines, and MUST NOT contain embedded newlines"; stdout carries only MCP messages,
// logs go to stderr). Methods: initialize, ping, tools/list, tools/call. No resources, prompts or notifications out.

export const MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_SERVER_NAME = "claude-manager";

export interface ToolResult {
  content: { type: "text"; text: string }[];
  isError?: boolean;
}
export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Always in the model's tool list, never behind tool search: a message turn (peers.direct.ts) has no tool search to load it with. */
  alwaysLoad?: true;
  handler(args: Record<string, unknown>): Promise<ToolResult>;
}

export const toolOk = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
/** A tool-level failure the model sees (not a protocol error). */
export const toolError = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

const RPC = { parse: -32700, invalid: -32600, method: -32601, params: -32602 } as const;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const reply = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });

/** One parsed JSON-RPC message in, the response out (null for notifications, which get none). */
export async function handleMessage(tools: McpTool[], msg: unknown): Promise<object | null> {
  if (!isRecord(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(isRecord(msg) ? msg.id : null, RPC.invalid, "invalid JSON-RPC request");
  const { id, method } = msg;
  const params = isRecord(msg.params) ? msg.params : {};
  if (id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion = typeof asked === "string" && MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0];
      return reply(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: MCP_SERVER_NAME, version: pkg.version } });
    }
    case "ping":
      return reply(id, {});
    case "tools/list":
      return reply(id, { tools: tools.map(({ name, description, inputSchema, alwaysLoad }) => ({ name, description, inputSchema, ...(alwaysLoad ? { _meta: { "anthropic/alwaysLoad": true } } : {}) })) });
    case "tools/call": {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return rpcError(id, RPC.params, `unknown tool "${String(params.name)}"`);
      try {
        return reply(id, await tool.handler(isRecord(params.arguments) ? params.arguments : {}));
      } catch (err) {
        return reply(id, toolError(`${tool.name} failed: ${(err as Error).message}`));
      }
    }
    default:
      return rpcError(id, RPC.method, `method not found: ${method}`);
  }
}

/**
 * Reads NDJSON from `input`, answers each line through `write` (one line per message). Requests run concurrently, since a
 * tool call may wait a long time. Resolves after EOF once every in-flight call has answered. `relay` (mcp.relay.ts) takes
 * the tool requests over once an update has replaced the binary.
 */
export async function serveStdio(tools: McpTool[], input: AsyncIterable<Uint8Array | string>, write: (line: string) => void, relay?: McpRelay): Promise<void> {
  const send = (m: object) => write(`${JSON.stringify(m)}\n`);
  const inflight = new Set<Promise<void>>();
  const dispatch = (line: string) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send(rpcError(null, RPC.parse, "parse error"));
      return;
    }
    const answer = relay ? relay.answer(msg).then((out) => out ?? handleMessage(tools, msg)) : handleMessage(tools, msg);
    const p: Promise<void> = answer.then((out) => { if (out) send(out); }).finally(() => inflight.delete(p));
    inflight.add(p);
  };
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of input) {
    buf += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      dispatch(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  }
  dispatch(buf);
  await Promise.all(inflight);
  await relay?.close();
}
