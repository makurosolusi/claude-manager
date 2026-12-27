import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendAlert, drainAlerts } from "../alerts/alerts.queue.ts";
import { readOwned } from "../host/host.owned.ts";
import { noteLook } from "../lessons/critic.record.ts";
import { takeMarks } from "../managers/topic.mark.ts";
import { beatKey, hasBeat, validBeatId } from "../policy/heartbeat.ts";
import { turnEndFor } from "../policy/turn.end.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { asksIn } from "../tasks/questions.detect.ts";
import { parseStatus } from "../verify/verify.claims.ts";
import { runningBriefs, stopGate, traceEvents } from "../verify/verify.gate.ts";
import { saveReport, verifyDir, writeManagerMeta, writeRecord } from "../verify/verify.store.ts";
import { REPORT_CAP_CHARS, ridOf } from "../verify/verify.types.ts";
import { buildRecord, closeBoard, resolveLooks, resolveReviews, trackOutcomes } from "./hook.verify.record.ts";
import { lintVoice, voiceNudge } from "../voice/voice.lint.ts";
import { lastOwnerText } from "../voice/voice.owner.ts";
import { configuredLanguage, listenLang } from "../telegram/telegram.lang.ts";
import { noteCmds } from "../pack/pack.cmds.ts";
import { projectKeyOf } from "../host/pins.ts";
import { isManagerSession } from "./hook.lifecycle.ts";
import { readStdinObject } from "./hook.stdin.ts";

export { buildRecord, REVIEW_ROLES } from "./hook.verify.record.ts";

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
  noteLook(str(input.agent_type), agentId, report);
  const cwd = str(input.cwd);
  const r = buildRecord({ key, agentId, role: str(input.agent_type) || "worker", cwd, report, events, mgrOffset: sizeOf(parent), overflow, reshaped: input.stop_hook_active === true, now: new Date() }, commitIn(cwd));
  writeRecord(r);
  if (cwd) noteCmds(projectKeyOf(cwd), events, r.role, cwd);
  if (parent) writeManagerMeta(key, parent);
  const brief = events.find((e) => e.kind === "brief")?.text ?? "";
  resolveReviews(r, brief);
  resolveLooks(r, brief, report, events);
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

/** Stop (manager only): the gate, then the open-work check, then the closing card when neither blocked. Cheap exits first: a worker. A missing verify dir skips only the gate. */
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
  const openWork = turnEndFor(key, input, env);
  if (openWork) return JSON.stringify({ decision: "block", reason: openWork });
  // The gate above reads the reply raw; what reaches the owner from here on has no task markers.
  await closeBoard(key, input, asksIn(takeMarks(str(input.last_assistant_message)).text));
  nudgeVoice(key, input);
  return "";
}

/** Queues one plain-words nudge for the next prompt when the reply is full of ids or jargon, or not in the owner's language. Never blocks. */
function nudgeVoice(key: string, input: Input): void {
  const reply = takeMarks(str(input.last_assistant_message)).text;
  if (!reply) return;
  let found = lintVoice(reply);
  if (!found.fires) {
    const configured = listenLang(configuredLanguage((line) => process.stderr.write(`claude-manager hook verify-stop: ${line}\n`)));
    // the transcript is read only when the cheap check passed and no language is configured
    found = lintVoice(reply, configured ? "" : lastOwnerText(str(input.transcript_path)), configured);
  }
  if (found.fires) appendAlert(key, { kind: "voice", text: voiceNudge(found) });
}

const HANDLERS = { "verify-subagent": subagentStop, "verify-post": postAgent, "verify-stop": stop } as const;
export type VerifyHook = keyof typeof HANDLERS;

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
