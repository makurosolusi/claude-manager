import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendAlert, drainAlerts } from "../alerts/alerts.queue.ts";
import { readOwned } from "../host/host.owned.ts";
import { beatKey, hasBeat, validBeatId } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import type { TraceEvent } from "../supervise/worker.trace.ts";
import { extractClaims, parseStatus } from "../verify/verify.claims.ts";
import { runningBriefs, stopGate, traceEvents } from "../verify/verify.gate.ts";
import { labelOf } from "../verify/verify.label.ts";
import { checkClaims, filesOf } from "../verify/verify.match.ts";
import { classifyRisk, modelFamily, needsVerify, spotCheck } from "../verify/verify.risk.ts";
import { readRecord, saveReport, verifyDir, writeManagerMeta, writeRecord } from "../verify/verify.store.ts";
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
  const spot = risk.level === "low" && spotCheck(rid, model);
  const base = {
    v: 1 as const, rid, key: a.key, agentId: a.agentId, role: a.role, model, cwd: a.cwd, at: a.now.toISOString(), status,
    briefHash: Bun.hash(brief).toString(16), files, commits: checks.flatMap((c) => (c.claim.kind === "commit" && c.verdict === "verified" && c.claim.ref ? [c.claim.ref] : [])),
    risk, checks, shape: { chars: a.report.length, reshaped: a.reshaped, overflow: a.overflow }, spot, blocks: 0, mgrOffset: a.mgrOffset,
  };
  const r: ReportRecord = { ...base, need: needsVerify(base) ? "verify" : "none", label: "" };
  return { ...r, label: labelOf(r) };
}

/** A DONE report by another model family that cites open records in its brief clears them as a review. */
function resolveReviews(r: ReportRecord, brief: string): void {
  if (r.status !== "DONE" || r.checks.some((c) => c.verdict === "contradicted")) return;
  for (const rid of new Set(brief.toLowerCase().match(RID_RE) ?? [])) {
    const cited = rid === r.rid ? null : readRecord(r.key, rid);
    if (!cited || cited.resolved || cited.need !== "verify" || modelFamily(cited.model) === modelFamily(r.model)) continue;
    writeRecord({ ...cited, resolved: { how: "review", at: r.at, ref: r.rid } });
  }
}

/** SubagentStop: the full report always goes to disk; no STATUS or over the cap blocks once for a reshape; then the record and its label. */
async function subagentStop(input: Input, env: Env): Promise<string> {
  const key = beatKey(input, env);
  const agentId = input.agent_id;
  if (!key || !validBeatId(agentId) || (!input.agent_type && !hasBeat(key, agentId))) return ""; // internal agent (spike S6)
  const session = str(input.session_id);
  const parent = str(input.transcript_path);
  const path = str(input.agent_transcript_path) || (parent && join(dirname(parent), session, "subagents", `agent-${agentId}.jsonl`));
  const events = path && existsSync(path) ? traceEvents(path, 0) : [];
  const report = str(input.last_assistant_message) || (events.filter((e) => e.kind === "text").at(-1) as { text?: string } | undefined)?.text || "";
  const rid = ridOf(agentId);
  const overflow = saveReport(key, rid, report);
  const status = parseStatus(report);
  if ((!status || report.length > REPORT_CAP_CHARS) && input.stop_hook_active !== true) {
    const why = status ? `is ${report.length} chars (cap ${REPORT_CAP_CHARS})` : "has no STATUS line";
    return JSON.stringify({ decision: "block", reason: `Your report ${why}. It is saved in full at ${overflow}. Reply with a report of at most ${REPORT_CAP_CHARS} chars: first line STATUS: DONE|PARTIAL|BLOCKED|FAILED, then claims and evidence, pointing to that file for detail.` });
  }
  const cwd = str(input.cwd);
  const r = buildRecord({ key, agentId, role: str(input.agent_type) || "worker", cwd, report, events, mgrOffset: sizeOf(parent), overflow, reshaped: input.stop_hook_active === true, now: new Date() }, commitIn(cwd));
  writeRecord(r);
  if (parent) writeManagerMeta(key, parent);
  resolveReviews(r, events.find((e) => e.kind === "brief")?.text ?? "");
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

/** Stop (manager only): the gate. Cheap exits first: a worker, no records for this manager. */
async function stop(input: Input, env: Env, main: string | undefined): Promise<string> {
  if (input.agent_id !== undefined && input.agent_id !== null) return "";
  const key = beatKey(input, env);
  if (!key || !existsSync(verifyDir(key)) || !isManager(input, env, main)) return "";
  const transcript = str(input.transcript_path) || null;
  const inFlight = `${JSON.stringify(input.background_tasks ?? [])}\n${runningBriefs(key, transcript, str(input.session_id))}`;
  const g = stopGate(key, { transcript, reply: str(input.last_assistant_message), inFlight });
  if (g.notify.length) {
    const { runNotify } = await import("../host/notify.ts");
    const title = `${basename(str(input.cwd)) || "manager"}: unverified worker report ${g.notify.map((r) => r.rid).join(", ")}`;
    const res = await runNotify(null, { kind: "verify", managerId: key, title });
    if (!res.ok) process.stderr.write(`claude-manager hook verify-stop: notify ${key} failed: ${res.error}\n`);
  }
  return g.block ? JSON.stringify({ decision: "block", reason: g.block }) : "";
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
