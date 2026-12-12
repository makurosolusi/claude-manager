import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendAlert, drainAlerts } from "../alerts/alerts.queue.ts";
import { BOARD_CLOSE_TIMEOUT_MS } from "../board/board.types.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import { readOwned } from "../host/host.owned.ts";
import { beatKey, hasBeat, validBeatId } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import type { TraceEvent } from "../supervise/worker.trace.ts";
import { extractClaims, parseStatus } from "../verify/verify.claims.ts";
import { runningBriefs, stopGate, traceEvents } from "../verify/verify.gate.ts";
import { labelOf, masked, maskChecks } from "../verify/verify.label.ts";
import { checkClaims, filesOf } from "../verify/verify.match.ts";
import { classifyRisk, modelFamily, needsVerify, spotCheck } from "../verify/verify.risk.ts";
import { noteReport, noteReverts, spotRate, trackLevel, TRACK_BRIEF_CHARS } from "../verify/verify.track.ts";
import { listRecords, readRecord, saveReport, verifyDir, writeManagerMeta, writeRecord } from "../verify/verify.store.ts";
import { REPORT_CAP_CHARS, type ReportRecord, RID_RE, ridOf } from "../verify/verify.types.ts";
import { isManagerSession } from "./hook.lifecycle.ts";
import { readStdinObject } from "./hook.stdin.ts";

// Verification hooks (plan §5 P1-A): `verify-subagent` (sync SubagentStop) checks a worker's claims against its own
// transcript and queues one label line; `verify-post` (PostToolUse Agent|Task) hands a foreground manager its labels;
// `verify-stop` (sync Stop) is the gate. All fail open: an error is one stderr line and the session goes on.

type Env = Record<string, string | undefined>;
type Input = HookInput & { agent_transcript_path?: unknown; last_assistant_message?: unknown; stop_hook_active?: unknown; background_tasks?: unknown };
const str = (v: unknown) => (typeof v === "string" ? v : "");
const sizeOf = (path: string) => (path && existsSync(path) ? statSync(path).size : 0);
const mainOf = (args: string[]) => (args.includes("--main") ? args[args.indexOf("--main") + 1] : undefined);

/** True when `hash` names a commit in `cwd`'s repository. */
const commitIn = (cwd: string) => (hash: string): boolean =>
  !!cwd && Bun.spawnSync(["git", "-C", cwd, "cat-file", "-e", `${hash}^{commit}`], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

/** The record of a worker report from its transcript events and final text. Pure apart from `commitExists`. */
export function buildRecord(a: { key: string; agentId: string; role: string; cwd: string; report: string; events: TraceEvent[]; mgrOffset: number; overflow: string; reshaped: boolean; now: Date }, commitExists: (h: string) => boolean): ReportRecord {
  const rid = ridOf(a.agentId);
  const status = parseStatus(a.report);
  const checks = checkClaims(extractClaims(a.report), a.events, commitExists);
  const files = filesOf(a.events);
  const commands = a.events.flatMap((e) => (e.kind === "call" && e.cmd ? [e.cmd] : []));
  const model = a.events.flatMap((e) => (e.kind === "usage" && e.model && !e.model.startsWith("<") ? [e.model] : [])).at(-1) ?? "";
  const brief = a.events.find((e) => e.kind === "brief")?.text ?? "";
  const risk = classifyRisk(files, commands);
  const track = trackLevel(a.role, model);
  const spot = risk.level === "low" && spotCheck(rid, model, spotRate(track.level, model));
  const base = {
    v: 1 as const, rid, key: a.key, agentId: a.agentId, role: a.role, model, cwd: a.cwd, at: a.now.toISOString(), status,
    briefHash: Bun.hash(brief).toString(16), files, brief: masked(brief.slice(0, TRACK_BRIEF_CHARS)), track: { acc: track.acc, n: track.n }, commits: checks.flatMap((c) => (c.claim.kind === "commit" && c.verdict === "verified" && c.claim.ref ? [c.claim.ref] : [])),
    risk, checks: maskChecks(checks), shape: { chars: a.report.length, reshaped: a.reshaped, overflow: a.overflow }, spot, blocks: 0, mgrOffset: a.mgrOffset,
  };
  const r: ReportRecord = { ...base, need: needsVerify(base) ? "verify" : "none", label: "" };
  return { ...r, label: labelOf(r) };
}

/** Roles whose report counts as a review of another worker's report. */
export const REVIEW_ROLES: readonly string[] = ["reviewer", "tester", "debugger"];

/** A DONE, uncontradicted report by a review role whose brief cites open records clears them, when both models are known and of different families. */
function resolveReviews(r: ReportRecord, brief: string): void {
  if (!REVIEW_ROLES.includes(r.role) || !r.model || r.status !== "DONE" || r.checks.some((c) => c.verdict === "contradicted")) return;
  for (const rid of new Set(brief.toLowerCase().match(RID_RE) ?? [])) {
    const cited = rid === r.rid ? null : readRecord(r.key, rid);
    if (!cited || cited.resolved || cited.need !== "verify" || !cited.model || modelFamily(cited.model) === modelFamily(r.model)) continue;
    writeRecord({ ...cited, resolved: { how: "review", at: r.at, ref: r.rid } });
  }
}

/** The report's outcomes go to the track record, then the manager's reverted commits; a failure is one stderr line and never loses the label. */
function trackOutcomes(r: ReportRecord, brief: string): void {
  try {
    noteReport(r, brief, REVIEW_ROLES);
    noteReverts(listRecords(r.key));
  } catch (err) {
    process.stderr.write(`claude-manager hook verify-subagent: track record for ${r.rid} failed: ${(err as Error).message.slice(0, 300)}\n`);
  }
}

/**
 * The worker's parent is a manager under claude-manager, by the signals `isManagerSession` (hook.lifecycle.ts:44) uses:
 * a host child (CLAUDE_MANAGER_HOST_SESSION), a host-owned session (owned.json), or a session of an install whose main
 * agent is the manager (`--main`, written as settings `agent`). The SubagentStop `agent_type` is the worker's, so the
 * parent's agent is taken as the installed main agent.
 */
const parentIsManager = (input: Input, env: Env, main: string | undefined) =>
  isManagerSession({ session_id: input.session_id, cwd: input.cwd, agent_type: main ?? null }, env, readOwned(), main);

/** SubagentStop (managers' workers only): the full report goes to disk; no STATUS or over the cap blocks once for a reshape; then the record and its label. */
async function subagentStop(input: Input, env: Env, main: string | undefined): Promise<string> {
  const key = beatKey(input, env);
  const agentId = input.agent_id;
  if (!key || !validBeatId(agentId) || (!input.agent_type && !hasBeat(key, agentId))) return ""; // internal agent (spike S6)
  if (!parentIsManager(input, env, main)) return "";
  const session = str(input.session_id);
  const parent = str(input.transcript_path);
  const path = str(input.agent_transcript_path) || (parent && join(dirname(parent), session, "subagents", `agent-${agentId}.jsonl`));
  if (!path || !existsSync(path)) return ""; // no worker transcript: an internal agent (e.g. the compaction summarizer), not a worker
  const events = traceEvents(path, 0);
  const report = str(input.last_assistant_message) || (events.filter((e) => e.kind === "text").at(-1) as { text?: string } | undefined)?.text || "";
  const rid = ridOf(agentId);
  // The reshape pass (stop_hook_active) keeps the full first report; it is saved again only if the first pass saved nothing.
  const saved = join(verifyDir(key), `${rid}.report.md`);
  const overflow = input.stop_hook_active !== true || !existsSync(saved) ? saveReport(key, rid, report) : saved;
  const status = parseStatus(report);
  if ((!status || report.length > REPORT_CAP_CHARS) && input.stop_hook_active !== true) {
    const why = status ? `is ${report.length} chars (cap ${REPORT_CAP_CHARS})` : "has no STATUS line";
    return JSON.stringify({ decision: "block", reason: `Your report ${why}. It is saved in full at ${overflow}. Reply with a report of at most ${REPORT_CAP_CHARS} chars: first line STATUS: DONE|PARTIAL|BLOCKED|FAILED, then claims and evidence, pointing to that file for detail.` });
  }
  const cwd = str(input.cwd);
  const r = buildRecord({ key, agentId, role: str(input.agent_type) || "worker", cwd, report, events, mgrOffset: sizeOf(parent), overflow, reshaped: input.stop_hook_active === true, now: new Date() }, commitIn(cwd));
  writeRecord(r);
  if (parent) writeManagerMeta(key, parent);
  const brief = events.find((e) => e.kind === "brief")?.text ?? "";
  resolveReviews(r, brief);
  trackOutcomes(r, brief);
  appendAlert(key, { kind: "verify", agentId, text: r.label });
  return "";
}

const isManager = (input: Input, env: Env, main: string | undefined) => isManagerSession(input, env, readOwned(), main);

/** PostToolUse on Agent|Task: a foreground worker's label (and any other queued alert) for the manager. Background launches get theirs on UserPromptSubmit. */
function postAgent(input: Input, env: Env, main: string | undefined): string {
  const ti = (input.tool_input && typeof input.tool_input === "object" ? input.tool_input : {}) as { run_in_background?: unknown };
  if (ti.run_in_background === true || input.agent_id !== undefined && input.agent_id !== null) return "";
  const key = beatKey(input, env);
  if (!key || !isManager(input, env, main)) return "";
  const text = drainAlerts(key).join("\n");
  return text ? JSON.stringify({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } }) : "";
}

/**
 * The closing card (Work board): the host builds and saves it from its own state. Fail-open within BOARD_CLOSE_TIMEOUT_MS: a stopped
 * host or an unknown manager (a terminal install the host does not own) is silent, any other failure is one stderr line.
 */
const DID_NOT_ANSWER = /did not answer/;

async function closeBoard(key: string, input: Input): Promise<void> {
  try {
    await hostCall({ verb: "board.close", args: { managerId: key, backgroundTasks: input.background_tasks } }, { timeoutMs: BOARD_CLOSE_TIMEOUT_MS });
  } catch (err) {
    // A stopped host is normal; a host that did not answer in time is not, and says so (HostDownError, "did not answer").
    if ((err instanceof HostDownError && !DID_NOT_ANSWER.test(err.message)) || (err instanceof HostCallError && err.status === 404)) return;
    process.stderr.write(`claude-manager hook verify-stop: closing card for ${key} failed: ${(err as Error).message.slice(0, 300)}\n`);
  }
}

/** Stop (manager only): the gate, then the closing card when the gate did not block. Cheap exits first: a worker. A missing verify dir skips only the gate. */
async function stop(input: Input, env: Env, main: string | undefined): Promise<string> {
  if (input.agent_id !== undefined && input.agent_id !== null) return "";
  const key = beatKey(input, env);
  if (!key || !isManager(input, env, main)) return "";
  if (existsSync(verifyDir(key))) {
    const transcript = str(input.transcript_path) || null;
    const inFlight = `${JSON.stringify(input.background_tasks ?? [])}\n${runningBriefs(key, transcript, str(input.session_id))}`;
    const g = stopGate(key, { transcript, reply: str(input.last_assistant_message), inFlight });
    if (g.notify.length) {
      const { runNotify } = await import("../host/notify.ts");
      const title = `${basename(str(input.cwd)) || "manager"}: unverified worker report ${g.notify.map((r) => r.rid).join(", ")}`;
      const res = await runNotify(null, { kind: "verify", managerId: key, title });
      if (!res.ok) process.stderr.write(`claude-manager hook verify-stop: notify ${key} failed: ${res.error}\n`);
    }
    if (g.block) return JSON.stringify({ decision: "block", reason: g.block });
  }
  await closeBoard(key, input);
  return "";
}

const HANDLERS = { "verify-subagent": subagentStop, "verify-post": postAgent, "verify-stop": stop } as const;
export type VerifyHook = keyof typeof HANDLERS;
export const VERIFY_HOOKS = Object.keys(HANDLERS) as VerifyHook[];

/** `claude-manager hook verify-subagent|verify-post|verify-stop [--main <agent>]`. Always 0; a failure prints nothing and one stderr line. */
export async function runVerifyHook(name: VerifyHook, args: string[], env: Env = process.env): Promise<number> {
  let out = "";
  try {
    out = await HANDLERS[name]((await readStdinObject()) as Input, env, mainOf(args));
  } catch (err) {
    // A parse error can quote the input: name only. Our own errors carry the operation and path.
    const why = err instanceof SyntaxError ? err.name : `${(err as NodeJS.ErrnoException).code ?? (err as Error).name}: ${(err as Error).message.slice(0, 300)}`;
    process.stderr.write(`claude-manager hook ${name}: failed (${why}); continuing without the check\n`);
  }
  process.stdout.write(out);
  return 0;
}
