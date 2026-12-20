import { createHash } from "node:crypto";
import type {
  AnthropicBlock,
  AnthropicInMessage,
  AnthropicRequest,
  AnthropicTool,
  AnthropicToolChoice,
  OpenAIChatRequest,
  OpenAIContentPart,
  OpenAIMessage,
  OpenAITool,
  OpenAIToolCall,
  OpenAIToolChoice,
} from "./gateway.types.ts";

// Anthropic Messages request -> OpenAI chat/completions request (plan §4 "Request"). Pure: no I/O, no logging.

/** OpenAI's function-name rule; anything else is renamed to `prefix_<8-hex sha256>` and mapped back in the answer. */
const TOOL_NAME_OK = /^[A-Za-z0-9_-]{1,64}$/;
const TOOL_NAME_MAX = 64;
const HASH_HEX = 8;
const DOCUMENT_OMITTED = "[document omitted]";
const IMAGE_OMITTED = "[image omitted]";

export interface ToOpenAIOptions {
  /** The upstream model name (already mapped from the Claude tier). */
  model: string;
  /** Send `max_tokens` instead of `max_completion_tokens` (providers that reject the newer name). */
  legacyMaxTokens?: boolean;
}

/** The provider-safe name for `name`, recording a renamed one in `names` (safe name -> original). */
function safeToolName(name: string, names: Map<string, string>): string {
  if (TOOL_NAME_OK.test(name)) return name;
  const hash = createHash("sha256").update(name).digest("hex").slice(0, HASH_HEX);
  const prefix = name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, TOOL_NAME_MAX - HASH_HEX - 1);
  const safe = `${prefix}_${hash}`;
  names.set(safe, name);
  return safe;
}

function blocksOf(content: string | AnthropicBlock[] | undefined): AnthropicBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content : [];
}

function systemText(system: AnthropicRequest["system"]): string {
  return blocksOf(system)
    .map((b) => (b.type === "text" ? b.text : ""))
    .filter(Boolean)
    .join("\n\n");
}

function imagePart(b: Extract<AnthropicBlock, { type: "image" }>): OpenAIContentPart | null {
  const s = b.source;
  if (s?.type === "base64") return { type: "image_url", image_url: { url: `data:${s.media_type};base64,${s.data}` } };
  if (s?.type === "url") return { type: "image_url", image_url: { url: s.url } };
  return null;
}

/** A tool result's content as plain text; images inside it are replaced in phase 1. */
function toolResultText(content: string | AnthropicBlock[] | undefined): string {
  return blocksOf(content)
    .map((b) => (b.type === "text" ? b.text : b.type === "image" ? IMAGE_OMITTED : b.type === "document" ? DOCUMENT_OMITTED : ""))
    .filter(Boolean)
    .join("\n");
}

/** A user turn: its tool results first (as `tool` messages, right after the assistant's calls), then its own content. */
function userMessages(m: AnthropicInMessage): OpenAIMessage[] {
  if (typeof m.content === "string") return [{ role: "user", content: m.content }];
  const out: OpenAIMessage[] = [];
  const parts: OpenAIContentPart[] = [];
  for (const b of blocksOf(m.content)) {
    if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: toolResultText(b.content) });
    else if (b.type === "text") parts.push({ type: "text", text: b.text });
    else if (b.type === "image") {
      const p = imagePart(b);
      if (p) parts.push(p);
    } else if (b.type === "document") parts.push({ type: "text", text: DOCUMENT_OMITTED });
  }
  if (parts.length === 1 && parts[0]?.type === "text") out.push({ role: "user", content: parts[0].text });
  else if (parts.length > 0) out.push({ role: "user", content: parts });
  return out;
}

function assistantMessage(m: AnthropicInMessage, names: Map<string, string>): OpenAIMessage | null {
  if (typeof m.content === "string") return { role: "assistant", content: m.content };
  const texts: string[] = [];
  const calls: OpenAIToolCall[] = [];
  for (const b of blocksOf(m.content)) {
    if (b.type === "text" && b.text) texts.push(b.text);
    else if (b.type === "tool_use") {
      const args = JSON.stringify(b.input ?? {});
      calls.push({ id: b.id, type: "function", function: { name: safeToolName(b.name, names), arguments: args } });
    }
  }
  if (texts.length === 0 && calls.length === 0) return null;
  const content = texts.length > 0 ? texts.join("\n\n") : null;
  return calls.length > 0 ? { role: "assistant", content, tool_calls: calls } : { role: "assistant", content };
}

function isCustomTool(t: AnthropicTool): boolean {
  return t.type === undefined || t.type === "custom";
}

function toolOf(t: AnthropicTool, names: Map<string, string>): OpenAITool {
  const fn: OpenAITool["function"] = { name: safeToolName(t.name, names), parameters: t.input_schema ?? { type: "object" } };
  if (t.description) fn.description = t.description;
  return { type: "function", function: fn };
}

function toolChoiceOf(c: AnthropicToolChoice, names: Map<string, string>): OpenAIToolChoice {
  switch (c.type) {
    case "any":
      return "required";
    case "none":
      return "none";
    case "tool":
      return { type: "function", function: { name: safeToolName(c.name, names) } };
    default:
      return "auto";
  }
}

/**
 * Translates an Anthropic Messages body into a chat/completions body. `toolNames` maps each renamed tool name back
 * to the original (only renamed names are in it), for `fromOpenAI` and `translateStream`.
 */
export function toOpenAI(body: AnthropicRequest, o: ToOpenAIOptions): { req: OpenAIChatRequest; toolNames: Map<string, string> } {
  const toolNames = new Map<string, string>();
  const messages: OpenAIMessage[] = [];
  const system = systemText(body.system);
  if (system) messages.push({ role: "system", content: system });
  for (const m of body.messages ?? []) {
    if (m.role === "assistant") {
      const a = assistantMessage(m, toolNames);
      if (a) messages.push(a);
    } else messages.push(...userMessages(m));
  }
  const req: OpenAIChatRequest = { model: o.model, messages };
  const tools = (body.tools ?? []).filter(isCustomTool).map((t) => toolOf(t, toolNames));
  if (tools.length > 0) {
    req.tools = tools;
    if (body.tool_choice) req.tool_choice = toolChoiceOf(body.tool_choice, toolNames);
    if (body.tool_choice?.disable_parallel_tool_use) req.parallel_tool_calls = false;
  }
  if (typeof body.max_tokens === "number") {
    if (o.legacyMaxTokens) req.max_tokens = body.max_tokens;
    else req.max_completion_tokens = body.max_tokens;
  }
  if (body.stop_sequences?.length) req.stop = body.stop_sequences;
  if (typeof body.temperature === "number") req.temperature = body.temperature;
  if (typeof body.top_p === "number") req.top_p = body.top_p;
  if (body.stream) {
    req.stream = true;
    req.stream_options = { include_usage: true };
  }
  return { req, toolNames };
}
