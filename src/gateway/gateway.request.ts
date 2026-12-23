import { createHash } from "node:crypto";
import type {
  AnthropicBlock,
  AnthropicInMessage,
  AnthropicRequest,
  AnthropicTool,
  AnthropicToolChoice,
  AnthropicToolResultBlock,
  OpenAIChatRequest,
  OpenAIContentPart,
  OpenAIMessage,
  OpenAIReasoningEffort,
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
const IMAGE_UNSEEN = "[picture left out: this connection cannot see pictures]";
const IMAGE_MOVED = "[image in the next user message]";
/** Thinking budgets below these map to `low` and `medium` reasoning effort; anything larger is `high`. */
const LOW_EFFORT_BELOW = 4_000;
const MEDIUM_EFFORT_BELOW = 16_000;
/**
 * Most tools sent upstream in one request. OpenAI-type endpoints reject more (a measured proxy answered 400
 * "Request body is not valid for this endpoint" at 129 tools; 128 passed). Over the cap, the forced tool, tools used
 * in the conversation, built-ins, then MCP tools (`mcp__` names) are kept in that priority; the rest are left out.
 */
export const MAX_TOOLS = 128;
const MCP_PREFIX = "mcp__";

export interface ToOpenAIOptions {
  /** The upstream model name (already mapped from the Claude tier). */
  model: string;
  /** Send `max_tokens` instead of `max_completion_tokens` (providers that reject the newer name). */
  legacyMaxTokens?: boolean;
  /** Leave out `reasoning_effort` (providers that reject the parameter). */
  noReasoningEffort?: boolean;
}

/** Anthropic effort levels clamped to OpenAI's three; `xhigh` and `max` have no OpenAI counterpart above `high`. */
const EFFORT: Record<string, OpenAIReasoningEffort> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };

/**
 * The OpenAI reasoning effort for Anthropic thinking: `{type: "enabled", budget_tokens}` by budget, or
 * `{type: "adaptive"}` with `output_config.effort` by level. Undefined otherwise (adaptive without an effort leaves
 * the provider's default).
 */
export function reasoningEffortOf(thinking: unknown, outputConfig?: unknown): OpenAIReasoningEffort | undefined {
  const t = thinking as { type?: unknown; budget_tokens?: unknown } | null | undefined;
  if (t?.type === "adaptive") {
    const effort = (outputConfig as { effort?: unknown } | null | undefined)?.effort;
    return typeof effort === "string" ? EFFORT[effort.toLowerCase()] : undefined;
  }
  if (t?.type !== "enabled" || typeof t.budget_tokens !== "number") return undefined;
  if (t.budget_tokens < LOW_EFFORT_BELOW) return "low";
  return t.budget_tokens < MEDIUM_EFFORT_BELOW ? "medium" : "high";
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

/** `messages` with every picture replaced by a line that says so (for a provider that refuses them), or null when there is none. */
export function withoutImages(messages: AnthropicInMessage[]): AnthropicInMessage[] | null {
  let found = false;
  const strip = (content: string | AnthropicBlock[] | undefined) => typeof content === "string" || !Array.isArray(content) ? content : content.map((b): AnthropicBlock => {
    if (b.type === "tool_result") return { ...b, content: strip(b.content) } as AnthropicBlock;
    if (b.type !== "image") return b;
    found = true;
    return { type: "text", text: IMAGE_UNSEEN };
  });
  const out = messages.map((m) => ({ ...m, content: strip(m.content) }) as AnthropicInMessage);
  return found ? out : null;
}

/**
 * A tool result's content as plain text. OpenAI `tool` messages cannot carry images, so each usable image is replaced
 * by a marker and appended to `moved` (labelled with the result's id) for the user message that follows.
 */
function toolResultText(b: AnthropicToolResultBlock, moved: OpenAIContentPart[]): string {
  const texts: string[] = [];
  for (const c of blocksOf(b.content)) {
    if (c.type === "text") texts.push(c.text);
    else if (c.type === "document") texts.push(DOCUMENT_OMITTED);
    else if (c.type === "image") {
      const p = imagePart(c);
      if (!p) texts.push(IMAGE_OMITTED);
      else {
        texts.push(IMAGE_MOVED);
        moved.push({ type: "text", text: `(image from tool result ${b.tool_use_id})` }, p);
      }
    }
  }
  return texts.filter(Boolean).join("\n");
}

/**
 * A user turn: its tool results first (as `tool` messages, right after the assistant's calls), then one user message
 * with the images moved out of those results followed by the turn's own content.
 */
function userMessages(m: AnthropicInMessage): OpenAIMessage[] {
  if (typeof m.content === "string") return [{ role: "user", content: m.content }];
  const out: OpenAIMessage[] = [];
  const parts: OpenAIContentPart[] = [];
  const moved: OpenAIContentPart[] = [];
  for (const b of blocksOf(m.content)) {
    if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: toolResultText(b, moved) });
    else if (b.type === "text") parts.push({ type: "text", text: b.text });
    else if (b.type === "image") {
      const p = imagePart(b);
      if (p) parts.push(p);
    } else if (b.type === "document") parts.push({ type: "text", text: DOCUMENT_OMITTED });
  }
  parts.unshift(...moved);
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

/** Names of tools the conversation already called, newest first. */
function usedToolNames(messages: AnthropicInMessage[]): string[] {
  const used: string[] = [];
  for (const m of [...messages].reverse()) {
    if (m.role !== "assistant") continue;
    const blocks = blocksOf(m.content);
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i]!;
      if (b.type === "tool_use" && !used.includes(b.name)) used.push(b.name);
    }
  }
  return used;
}

/**
 * The tools to send, capped at `MAX_TOOLS`. Priority: the tool forced by `tool_choice`, then tools already called in
 * the conversation (newest first), then built-ins, then MCP tools in their given order. The kept tools keep their
 * original order, so the same input gives the same bytes. Every tool's name is registered in `names` first, so a call
 * to a left-out tool still maps back to its name. `dropped` lists the left-out names in the original order.
 */
function cappedTools(
  tools: AnthropicTool[],
  forced: string | undefined,
  used: string[],
  names: Map<string, string>,
): { tools: OpenAITool[]; dropped: string[] } {
  const all = tools.map((t) => ({ name: t.name, tool: toolOf(t, names) }));
  if (all.length <= MAX_TOOLS) return { tools: all.map((t) => t.tool), dropped: [] };
  const mcp = (t: { name: string }) => t.name.startsWith(MCP_PREFIX);
  const rank = (t: { name: string }): number => (t.name === forced ? 0 : used.includes(t.name) ? 1 : mcp(t) ? 3 : 2);
  const keep = new Set(
    all
      .map((t, i) => ({ t, i, r: rank(t), u: used.indexOf(t.name) }))
      .sort((a, b) => a.r - b.r || (a.r === 1 ? a.u - b.u : 0) || a.i - b.i)
      .slice(0, MAX_TOOLS)
      .map((x) => x.t),
  );
  return {
    tools: all.filter((t) => keep.has(t)).map((t) => t.tool),
    dropped: all.filter((t) => !keep.has(t)).map((t) => t.name),
  };
}

const DROPPED_LISTED = 20;

/** The one-line system note naming the tools left out of this request. */
function droppedNote(dropped: string[]): string {
  const shown = dropped.slice(0, DROPPED_LISTED).join(", ");
  const more = dropped.length > DROPPED_LISTED ? `, … (first ${DROPPED_LISTED})` : "";
  return `[claude-manager] This connection accepts at most ${MAX_TOOLS} tools; ${dropped.length} were left out: ${shown}${more}. If a task needs one, say so.`;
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
export function toOpenAI(
  body: AnthropicRequest,
  o: ToOpenAIOptions,
): { req: OpenAIChatRequest; toolNames: Map<string, string>; dropped: string[] } {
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
  const forced = body.tool_choice?.type === "tool" ? body.tool_choice.name : undefined;
  const { tools, dropped } = cappedTools((body.tools ?? []).filter(isCustomTool), forced, usedToolNames(body.messages ?? []), toolNames);
  if (dropped.length > 0) {
    const note = droppedNote(dropped);
    const first = messages[0];
    if (first?.role === "system" && typeof first.content === "string") first.content = `${first.content}\n\n${note}`;
    else messages.unshift({ role: "system", content: note });
  }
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
  const effort = o.noReasoningEffort ? undefined : reasoningEffortOf(body.thinking, body.output_config);
  if (effort) req.reasoning_effort = effort;
  if (body.stream) {
    req.stream = true;
    req.stream_options = { include_usage: true };
  }
  return { req, toolNames, dropped };
}
