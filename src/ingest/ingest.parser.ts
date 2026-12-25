import { withoutLabels } from "../attachments/picture.marks.ts";
import { auditDetail, type LogDetail } from "../policy/audit.detail.ts";
import { stripRef } from "../tasks/reply.line.ts";
import type { Usage } from "./pricing.service.ts";

export interface SessionPatch {
  id: string;
  cwd?: string;
  branch?: string;
  version?: string;
  ts?: string;
  title?: string;
  mainAgent?: string;
  ccCost?: number;
}

export interface RequestRow extends Usage {
  message_id: string;
  request_id: string | null;
  session_id: string;
  agent_id: string | null;
  ts: string;
  model: string;
  /** Model the client asked for (transcript `requestedModel`); null when the entry has none. */
  requested_model: string | null;
  effort: string | null;
  thinking: number;
  stop_reason: string | null;
  is_sidechain: number;
}

export type ToolCallRow = {
  tool_use_id: string;
  message_id: string;
  session_id: string;
  agent_id: string | null;
  ts: string;
  name: string;
  subagent_type: string | null;
  model: string | null;
  /** JSON of the call's project, target and command; null = not recorded. */
  detail: string | null;
}

export type PromptRow = {
  uuid: string;
  prompt_id: string | null;
  session_id: string;
  agent_id: string | null;
  ts: string;
  source: string | null;
  text: string | null;
}

export type CompactionRow = {
  uuid: string;
  session_id: string;
  agent_id: string | null;
  ts: string;
  trigger: string | null;
  pre_tokens: number | null;
  post_tokens: number | null;
}

export interface ParsedEntry {
  session?: SessionPatch;
  request?: RequestRow;
  tools?: ToolCallRow[];
  prompt?: PromptRow;
  compaction?: CompactionRow;
}

export interface ParseContext {
  /** Agent id from the subagent file name; null for a main session file. */
  agentId: string | null;
  storePromptText: boolean;
  /** Session names claude-manager generated (`ManagerRecord.sessionName`); null when unknown, then no custom title is read. */
  generatedNames?: ReadonlySet<string> | null;
  /** The owner's level for call detail; absent = "off" (nothing is kept). */
  logDetail?: LogDetail;
  /** Calls before this ISO time get no detail. */
  detailSince?: string;
}

// The transcript format is internal and grows new entry types each release, so only lines that can
// matter are JSON-parsed. Inside JSON strings quotes are escaped, so these raw markers only match keys.
const MARKERS = ['"type":"assistant"', '"type":"user"', '"subtype":"compact_boundary"', '"type":"cost-state"', '"type":"ai-title"', '"type":"custom-title"', '"type":"agent-setting"'];

export const isCandidate = (line: string) =>
  MARKERS.some((m) => line.includes(m)) && !line.includes('"toolUseResult":');

/** Cheap test for a line that may hold a tool result; those can be megabytes, so only these are parsed. */
export const isResultLine = (line: string) => line.includes('"type":"tool_result"');

type Json = Record<string, any>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Which calls an entry answers and whether each failed; nothing else of a result is read. */
export function toolResults(e: Json): { tool_use_id: string; failed: number }[] {
  const content = e.type === "user" ? e.message?.content : null;
  if (!Array.isArray(content)) return [];
  return content
    .filter((b: Json) => b?.type === "tool_result" && str(b.tool_use_id))
    .map((b: Json) => ({ tool_use_id: b.tool_use_id, failed: b.is_error === true ? 1 : 0 }));
}

// A message text given to a command (`telegram send --text …`, `nodes ask --body …`) is dropped with all that follows it.
const MESSAGE_FLAG = /(\s--(?:text|body|message))(?=[=\s"']).*$/s;

/**
 * What a call touched, as `auditDetail` words it. A command is cut at `<<` (a heredoc is file contents) and at a message
 * flag; MCP input is never read. Null when there is nothing to name or `logDetail` is off.
 */
function callDetail(name: string, input: unknown, cwd: string | undefined, level: LogDetail): string | null {
  if (level === "off" || name.startsWith("mcp__") || !input || typeof input !== "object") return null;
  const command = (input as Json).command;
  const safe = typeof command === "string" ? { command: command.split("<<", 1)[0]!.replace(MESSAGE_FLAG, "$1") } : input;
  const d = auditDetail({ tool_name: name, tool_input: safe, cwd }, "", level, {});
  if (!d?.target && !d?.command) return null;
  return JSON.stringify({ project: d.project, target: d.target, command: d.command });
}

/** Maps one transcript entry to DB rows; unknown/irrelevant entries yield {}. */
export function parseEntry(e: Json, ctx: ParseContext): ParsedEntry {
  const sessionId = str(e.sessionId);
  if (!sessionId) return {};
  const ts = str(e.timestamp) ?? undefined;
  const agentId = ctx.agentId ?? str(e.agentId);

  switch (e.type) {
    case "ai-title":
      return { session: { id: sessionId, title: str(e.aiTitle) ?? undefined } };
    case "custom-title": {
      // The owner's /rename names the session; a name claude-manager generated never hides Claude's own title.
      const own = str(e.customTitle)?.trim();
      return own && ctx.generatedNames && !ctx.generatedNames.has(own) ? { session: { id: sessionId, title: own } } : {};
    }
    case "agent-setting":
      return { session: { id: sessionId, mainAgent: str(e.agentSetting) ?? undefined } };
    case "cost-state":
      // Only the main transcript's running total describes the session.
      return ctx.agentId || typeof e.totalCostUSD !== "number" ? {} : { session: { id: sessionId, ccCost: e.totalCostUSD } };
    case "system":
      if (e.subtype !== "compact_boundary" || !ts || !str(e.uuid)) return {};
      return {
        compaction: {
          uuid: e.uuid,
          session_id: sessionId,
          agent_id: agentId,
          ts,
          trigger: str(e.compactMetadata?.trigger),
          pre_tokens: e.compactMetadata?.preTokens ?? null,
          post_tokens: e.compactMetadata?.postTokens ?? null,
        },
      };
    case "assistant":
    case "user":
      break;
    default:
      return {};
  }
  if (!ts) return {};
  const session: SessionPatch = {
    id: sessionId,
    ts,
    cwd: str(e.cwd) ?? undefined,
    branch: str(e.gitBranch) ?? undefined,
    version: str(e.version) ?? undefined,
  };
  return e.type === "assistant" ? { session, ...parseAssistant(e, sessionId, agentId, ts, ctx) } : { session, ...parseUser(e, sessionId, agentId, ts, ctx) };
}

function parseAssistant(e: Json, sessionId: string, agentId: string | null, ts: string, ctx: ParseContext): ParsedEntry {
  const m = e.message;
  const u = m?.usage;
  if (!u || !str(m.id) || !str(m.model) || m.model === "<synthetic>") return {};
  const split = u.cache_creation;
  const request: RequestRow = {
    message_id: m.id,
    request_id: str(e.requestId),
    session_id: sessionId,
    agent_id: agentId,
    ts,
    model: m.model,
    requested_model: str(e.requestedModel),
    effort: str(e.effort),
    speed: str(u.speed),
    geo: str(u.inference_geo),
    input: num(u.input_tokens),
    // Old transcripts have no 5m/1h split; all writes were 5m then.
    cache_5m: split ? num(split.ephemeral_5m_input_tokens) : num(u.cache_creation_input_tokens),
    cache_1h: split ? num(split.ephemeral_1h_input_tokens) : 0,
    cache_read: num(u.cache_read_input_tokens),
    output: num(u.output_tokens),
    thinking: num(u.output_tokens_details?.thinking_tokens),
    web_search: num(u.server_tool_use?.web_search_requests),
    stop_reason: str(m.stop_reason),
    is_sidechain: e.isSidechain ? 1 : 0,
  };
  const level = ts >= (ctx.detailSince ?? "") ? (ctx.logDetail ?? "off") : "off";
  const tools: ToolCallRow[] = (Array.isArray(m.content) ? m.content : [])
    .filter((b: Json) => b?.type === "tool_use" && str(b.id) && str(b.name))
    .map((b: Json) => ({
      tool_use_id: b.id,
      message_id: m.id,
      session_id: sessionId,
      agent_id: agentId,
      ts,
      name: b.name,
      subagent_type: str(b.input?.subagent_type),
      model: str(b.input?.model),
      detail: callDetail(b.name, b.input, str(e.cwd) ?? undefined, level),
    }));
  return { request, tools };
}

function parseUser(e: Json, sessionId: string, agentId: string | null, ts: string, ctx: ParseContext): ParsedEntry {
  if (e.isMeta || e.toolUseResult !== undefined || !str(e.uuid)) return {};
  const content = withoutLabels(e.message?.content);
  let text: string;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content) && !content.some((b: Json) => b?.type === "tool_result")) {
    text = content.filter((b: Json) => b?.type === "text").map((b: Json) => b.text).join("\n");
  } else return {};
  const source = str(e.origin?.kind) ?? str(e.turnOrigin) ?? str(e.promptSource);
  return {
    prompt: {
      uuid: e.uuid,
      prompt_id: str(e.promptId),
      session_id: sessionId,
      agent_id: agentId,
      ts,
      source: source?.replace(/_/g, "-") ?? null,
      text: ctx.storePromptText ? stripRef(text) : null,
    },
  };
}
