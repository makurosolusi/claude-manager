import { redactSecrets } from "../policy/secret.redact.ts";
import type { UiEvent } from "./chat.events.ts";
import type { TurnError, TurnErrorClass, TurnErrorNext } from "./connection.types.ts";
import type { CutBy } from "./manager.record.ts";

// Why a chat turn failed, from what Claude Code really reported: the result (subtype, `result` text, `errors`), the turn's
// stream events (API retries, assistant errors, tool results, tool calls) and, when the child died, its exit and stderr.
// Pure. The words say the cause and what happens next; the raw text goes, redacted, to the Details view.

/** Classes the host sends again once by itself: the cause is on the API's or the wire's side, not in the turn. */
export const TRANSIENT: ReadonlySet<TurnErrorClass> = new Set(["overloaded", "server", "timeout", "network", "stream"]);
/** Tools that change nothing outside the conversation: a turn that used only these may be sent again safely. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["Read", "Grep", "Glob", "LS", "NotebookRead", "WebFetch", "WebSearch", "TodoWrite", "ToolSearch", "BashOutput", "TaskOutput", "TaskGet", "TaskList"]);
/** Why a transient failure is not sent again (`noResend`). */
export const NO_UUID_REASON = "this turn did not start from a message the host can send again (a task notification or another automatic turn)";
export const RETRY_PENDING_REASON = "an automatic retry is already pending for this chat";
/** The next step of a turn that broke off after a tool ran: the app sends its note by itself (connection.goon.ts). */
export const GOES_ON = "Some work was already done; the app checks it and goes on by itself, nothing to do";
/** The same, when the turn after that note broke off too: one note until a good turn. */
export const WENT_ON_ONCE = "It broke off again after the app went on by itself; check its work, then send it again";
/** A kept message no connection can take now (host.condenser.ts): the chat page says it in the owner's language. */
export const KEPT_WAITS = "No Claude connection can be used right now. Your message is kept and goes by itself once one works";
/** Failures that say nothing about the request itself, so going on is safe. */
const BROKEN: ReadonlySet<TurnErrorClass> = new Set([...TRANSIENT, "tool", "unknown"]);
/** Stderr lines kept for a failure nothing else explains, and the cap of the raw text. */
export const STDERR_LINES = 20;
export const RAW_MAX = 6000;

const HTTP_OVERLOADED = 529;
const HTTP_SERVER_ERROR = 500;
const HTTP_CLIENT_ERROR = 400;

export interface TurnFailureInput {
  /** The turn's error result; null when the child ended without one. */
  result: { subtype: string; text: string; errors: string[]; terminalReason: string | null } | null;
  /** The turn's stream events (only the kinds read here matter). */
  events: readonly UiEvent[];
  /** The claude child's exit; null while it still runs. `stderr`: its stderr tail either way. */
  exit: { code: number | null; signal: string | null } | null;
  stderr: string;
  /** Non-JSON stdout lines of the turn. */
  garbled: number;
  /** This turn is already the host's one automatic resend. */
  retried: boolean;
  /** The child died and the crash resume (crash.resume.ts) restarts the chat by itself. */
  resumes?: boolean;
  /** Side-effect tools the whole turn ran, counted apart from `events` (a capped window may have dropped early calls). */
  tools?: readonly string[];
  /** Why this turn can't be sent again (no message of its own, a retry already pending); unset = it can. */
  noResend?: string;
  /** Who interrupted the turn, when the host did (`turn_end.cut`); unset = no host or owner interrupt was recorded. */
  cut?: CutBy;
  /** What the local gateway saw fail for this turn's connection (its own facts); `at` is ISO. Only read when the API status is missing. */
  gateway?: { kind: "stream" | "status" | "network" | "gone"; status: number | null; type: string; at: string };
}

/** A denied tool result in the host's own words: a policy hook reason, the unattended-node deny or the approval timeout. */
// Anchored at the start of the preview, so a tool's own output that merely mentions "claude-manager" never counts.
const AUTO_DENY = /^\s*(?:claude-manager(?: sleep mode)?: |This node is unattended: nobody answers prompts here|The owner did not answer within \d+ minutes|The owner is asleep until )/;

/** What interrupted a turn, for the interrupted marker: a person, a named host rule, an automatic deny, or Claude Code itself. */
function interrupter(i: TurnFailureInput): string {
  const c = i.cut;
  if (c?.by === "owner") return "the owner (a person)";
  const host = c && (c.rule ?? { budget: "the budget guard", "send-now": `a new message sent with "now"`, restart: "a restart of the session", host: "the host" }[c.by]);
  if (host) return `${host}; no person did it`;
  const last = i.events.filter((e) => e.type === "tool_result").at(-1); // only the call the turn ended on
  const denied = last?.type === "tool_result" && last.isError && AUTO_DENY.test(last.preview);
  return denied ? "Claude Code after a tool call the policy denied automatically; no person did it" : "Claude Code itself; no person and no host interrupt was recorded";
}

/** `cause`: the plain-words cause alone (redacted); `message`: the cause and the next step. */
export interface TurnFailure { class: TurnErrorClass; cause: string; message: string; next: TurnErrorNext; retry: boolean }

/** Tool names the turn called (main session and workers) that may have changed something. */
export function sideEffectTools(events: readonly UiEvent[]): string[] {
  const names = events.flatMap((e) => (e.type === "message" ? e.toolUses.map((t) => t.name) : e.type === "worker" ? (e.toolUses ?? []).map((t) => t.name) : []));
  return [...new Set(names.filter((n) => !READ_ONLY_TOOLS.has(n)))];
}

/**
 * The API status and error type the turn's final words carry ("API Error: 529 {...overloaded_error...}"). Only when they
 * say nothing at all, an API retry that was the turn's last event stands in: an earlier retry never colours a later failure.
 */
function apiOf(texts: string[], events: readonly UiEvent[]): { status: number | null; type: string | null } {
  const all = texts.join("\n");
  const m = /API Error:\s*(\d{3})/i.exec(all);
  const type = /"type"\s*:\s*"([a-z_]+_error)"/.exec(all)?.[1] ?? null;
  const last = events.at(-1);
  if (all || last?.type !== "retry") return { status: m ? Number(m[1]) : null, type };
  return { status: last.status ?? null, type: last.error || null };
}

const lastLine = (s: string) => s.trim().split("\n").at(-1)?.trim().slice(0, 200) ?? "";
const firstLine = (s: string) => s.trim().split("\n")[0]?.trim().slice(0, 200) ?? "";

/** The class and cause the gateway's own failure facts name, for a turn with no API status; null when they name none. */
function gatewayCause(g: NonNullable<TurnFailureInput["gateway"]>): { class: TurnErrorClass; cause: string } | null {
  const t = new Date(g.at), pad = (n: number) => String(n).padStart(2, "0");
  const when = ` (local gateway, ${pad(t.getHours())}:${pad(t.getMinutes())})`;
  if (g.kind === "stream") return { class: "stream", cause: `The provider's answer broke off mid-stream${when}` };
  if (g.kind === "network") return { class: "network", cause: `The local gateway could not reach the provider${when}` };
  if (g.kind === "gone") return { class: "network", cause: `The local gateway this chat was started on is gone (the host restarted)${when}` };
  if (g.status === HTTP_OVERLOADED) return { class: "overloaded", cause: `The provider was overloaded (529)${when}` };
  if (g.status !== null && g.status >= HTTP_SERVER_ERROR) return { class: "server", cause: `The provider failed on its side (${g.status})${when}` };
  return null;
}

/** What a provider or Claude Code says when the conversation does not fit any more. */
export const TOO_LONG_RE = /prompt is too long|context (?:window|length)|too many tokens|exceeds? (?:the )?(?:max(?:imum)? )?context/i;

/** The cause only, in plain words, and the class. */
function causeOf(i: TurnFailureInput): { class: TurnErrorClass; cause: string } {
  const r = i.result;
  if (r && (r.subtype === "interrupted" || r.terminalReason === "interrupted" || r.terminalReason === "aborted")) return { class: "interrupted", cause: `The turn was interrupted by ${interrupter(i)}` };
  if (!r && i.garbled) return { class: "stream", cause: `Claude Code printed ${i.garbled} line${i.garbled === 1 ? "" : "s"} the host could not read, then ended the turn` };
  const texts = [r?.text ?? "", ...(r?.errors ?? []), ...i.events.flatMap((e) => (e.type === "message" && e.error ? [e.error, e.text] : []))].filter(Boolean);
  const all = texts.join("\n");
  const api = apiOf(texts, i.events);
  const said = api.type ? ` (${api.status ?? "?"} ${api.type})` : api.status ? ` (${api.status})` : "";
  if (TOO_LONG_RE.test(all)) return { class: "context", cause: "The conversation is too long for the model's context window" };
  if (api.status === HTTP_OVERLOADED || api.type === "overloaded_error") return { class: "overloaded", cause: `Claude's servers were overloaded${said}` };
  if (api.status !== null && api.status >= HTTP_SERVER_ERROR) return { class: "server", cause: `The Claude API failed on its side${said}` };
  if (api.status !== null && api.status >= HTTP_CLIENT_ERROR) return { class: "api", cause: `The Claude API refused the request${said}: ${firstLine(r?.text || all)}` };
  const gw = api.status === null && i.gateway ? gatewayCause(i.gateway) : null;
  if (gw) return gw;
  if (/timed? ?out|ETIMEDOUT/i.test(all)) return { class: "timeout", cause: "The request to Claude timed out" };
  if (/ECONNRESET|ECONNREFUSED|EPIPE|ENOTFOUND|EAI_AGAIN|socket hang up|connection error|fetch failed|network/i.test(all)) return { class: "network", cause: "The connection to Claude dropped (network reset)" };
  if (/\bhooks?\b/i.test(all)) return { class: "hook", cause: `A hook failed: ${firstLine(all)}` };
  const toolErr = i.events.filter((e) => e.type === "tool_result" && e.isError).at(-1);
  if (r?.subtype === "error_during_execution" && toolErr?.type === "tool_result") return { class: "tool", cause: `A tool failed and stopped the turn: ${firstLine(toolErr.preview)}` };
  if (!r && i.exit && (i.exit.signal || i.exit.code !== 0)) {
    const how = i.exit.signal ? `signal ${i.exit.signal}` : `exit code ${i.exit.code}`;
    const err = lastLine(i.stderr);
    return { class: "exit", cause: `Claude Code stopped mid-turn (${how})${err ? `: ${err}` : ""}` };
  }
  const what = r ? `${r.subtype || "error"}${firstLine(all) ? `: ${firstLine(all)}` : ""}` : "it ended without a result";
  return { class: "unknown", cause: `Claude Code ended the turn with an error it did not explain (${what})` };
}

/** The class, the plain-words cause plus next step, and whether the host sends the turn again once now. */
export function classifyTurn(i: TurnFailureInput): TurnFailure {
  const found = causeOf(i);
  const cls = found.class;
  const cause = redactSecrets(found.cause);
  if (cls === "interrupted") return { class: cls, cause, message: `${cause}; nothing to do`, next: "ignore", retry: false };
  if (!i.result && i.resumes) return { class: cls, cause, message: `${cause}. The host resumes the chat by itself`, next: "retried", retry: false };
  const tools = [...new Set([...(i.tools ?? []), ...sideEffectTools(i.events)])];
  // Not a retry of this path: the host condenses the chat first (host.condense.ts), and sends again only what was not worked on.
  if (cls === "context") return { class: cls, cause, message: `${cause}. The app tidies the chat's memory and goes on by itself; nothing to do`, next: "ignore", retry: false };
  const transient = TRANSIENT.has(cls) && i.result !== null; // a dead child is the crash resume's to restart
  if (i.result && tools.length && BROKEN.has(cls)) return { class: cls, cause, message: `${cause}. ${GOES_ON}`, next: "ignore", retry: false };
  if (transient && !i.retried && !tools.length && !i.noResend) return { class: cls, cause, message: `${cause}. The host sends the turn again once`, next: "retried", retry: true };
  const why = !transient ? STEP[cls] ?? "Check it, then send the message again"
    : i.retried ? "The automatic retry failed too; send it again later"
    : tools.length ? "The automatic retry could not run; send it again" // a dead child with work done: the crash resume did not take it
    : `Not resent automatically: ${i.noResend}; send it again if it is still needed`;
  return { class: cls, cause, message: `${cause}. ${why}`, next: "owner", retry: false };
}

const STEP: Partial<Record<TurnErrorClass, string>> = {
  api: "Fix the request or the connection, then send it again",
  hook: "Fix or disable the hook, then send it again",
  tool: "Check the tool's output, then send it again",
  exit: "Check the details, then resume the chat",
  stream: "Check the details, then resume the chat",
  unknown: "Open its Details in the dashboard, then send it again",
};

/** Classes whose Details carry the child's stderr tail: nothing in the stream explains them. */
const WITH_STDERR: ReadonlySet<TurnErrorClass> = new Set(["unknown", "exit", "stream"]);

/** The record's `lastError` for a failed turn (retry null: none ran yet), and whether to send the turn again once now. */
export function turnErrorOf(i: TurnFailureInput, at: string): { error: TurnError; retry: boolean; cause: string } {
  const f = classifyTurn(i);
  return { error: { class: f.class, message: f.message, at, next: f.next, retry: null, raw: rawOf(i, WITH_STDERR.has(f.class)) }, retry: f.retry, cause: f.cause };
}

/** What Claude Code really reported, redacted and capped: result, errors, API events, exit and (when asked) the stderr tail. */
export function rawOf(i: TurnFailureInput, withStderr: boolean): string {
  const r = i.result;
  const lines = [
    r ? `result: subtype=${r.subtype || "-"}${r.terminalReason ? ` terminal_reason=${r.terminalReason}` : ""}` : "result: none",
    ...(r?.text ? [`result text: ${r.text}`] : []),
    ...(r?.errors ?? []).map((e) => `error: ${e}`),
    ...i.events.flatMap((e) => (e.type === "retry" ? [`api retry ${e.attempt}/${e.max}: ${e.status ?? "-"} ${e.error}`] : e.type === "message" && e.error ? [`assistant error: ${e.error}: ${e.text.slice(0, 300)}`] : [])),
    ...(i.garbled ? [`unreadable stdout lines: ${i.garbled}`] : []),
    `claude child: ${i.exit ? `exit code ${i.exit.code ?? "none"}, signal ${i.exit.signal ?? "none"}` : "still running"}`,
    ...(withStderr && i.stderr.trim() ? ["stderr (last lines):", ...i.stderr.trimEnd().split("\n").slice(-STDERR_LINES)] : []),
  ];
  const text = redactSecrets(lines.join("\n"));
  return text.length > RAW_MAX ? `…${text.slice(-(RAW_MAX - 1))}` : text;
}
