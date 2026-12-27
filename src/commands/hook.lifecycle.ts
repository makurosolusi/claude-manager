import { closeSync, constants, openSync, writeSync } from "node:fs";
import { brainFile, brainQueueFile, BRAIN_FILE_MODE, ensureBrainRoot } from "../brain/brain.paths.ts";
import { BRAIN_RUN_ENV } from "../claude/run.env.ts";
import { INJECT_MAX_CHARS, ownerAddressLine, ownerLanguageLine, summaryFor, type InjectSource } from "../brain/brain.inject.ts";
import { latelyFor } from "../brain/brain.lately.ts";
import { readBrain } from "../brain/brain.store.ts";
import { deviceMapBlock } from "../brain/brain.devicemap.ts";
import { HOST_SESSION_ENV, readOwned, type OwnedMap } from "../host/host.owned.ts";
import { loadState } from "../host/host.state.ts";
import { identityLine } from "../host/manager.label.ts";
import { projectKeyOf } from "../host/pins.ts";
import { SESSION_NAME_ENV, SESSION_NAME_ID_ENV, validSessionName } from "../host/session.name.ts";
import { isManagerAgent } from "../managers/manager.kind.ts";
import { beatKey, readBeats, type Beat } from "../policy/heartbeat.ts";
import { carryText } from "../policy/carry.ts";
import { capsule, runningWorkers } from "../policy/resume.capsule.ts";
import { settleTaskStops } from "../policy/heartbeat.stop.ts";
import { dropOrder, pruneOrders } from "../policy/policy.orders.ts";
import { managerIdentity, workerIdentity } from "../policy/policy.identity.ts";
import { FOUNDATION } from "../roles/foundation.ts";
import { spawnContext } from "../roles/spawn.context.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { housekeepDue, spawnHousekeep, touchHousekeepStamp } from "../machine/housekeep.stamp.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { appendAudit, auditLine } from "./hook.audit.ts";
import { readStdin } from "./hook.command.ts";
import { loadSnapshot } from "./hook.snapshot.blocks.ts";
import { featureMapBlock } from "../features/features.map.ts";
import { nodesBlock } from "../nodes/nodes.context.ts";
import { feedbackBlock } from "../feedback/feedback.context.ts";
import { capsuleCheckpoint, preCompactText } from "./hook.compact.ts";
import { eventsBlock, prepareReminders, remindersBlock } from "./hook.reminders.ts";
import { channelMemory, type ChannelMemory } from "../telegram/telegram.memory.ts";
import { windowsLine } from "../windows/windows.context.ts";

// Fast path like `hook pre-tool-use`: no config store, no sqlite, never the host socket (PLAN/10 §7.4).

interface LifecycleInput extends HookInput {
  source?: unknown;
  /** SessionStart: the session's current custom title (`--name`, /rename or an earlier hook), if any. */
  session_title?: unknown;
}

export type LifecycleEvent = "session-start" | "subagent-start" | "pre-compact" | "stop" | "session-end";
/** SessionStart `additionalContext` cap per string (code.claude.com/docs/en/hooks). */
export const SESSION_CONTEXT_MAX_CHARS = 10_000;
/** Between two blocks of the start context. */
const BLOCK_GAP = "\n\n";
export const QUEUE_LINE_MAX_BYTES = 512;
/** Plain stdout of PreCompact becomes compaction instructions (code.claude.com/docs/en/hooks). */
export const PRESERVE_INSTRUCTIONS =
  "Keep in the summary: the goal and open tasks, the owner's latest orders and decisions, the next step, the ids of running workers, and worker results not yet reported to the owner.";

const SOURCES: readonly string[] = ["startup", "resume", "compact", "fork", "new"];
const SESSION_RE = /^[A-Za-z0-9_-]{1,100}$/;
type Env = Record<string, string | undefined>;

/** Whether this hook call belongs to a manager's main session; summarizer runs and subagents never do. */
export function isManagerSession(input: LifecycleInput, env: Env, owned: OwnedMap, mainAgent?: string): boolean {
  if (env[BRAIN_RUN_ENV] || (input.agent_id !== undefined && input.agent_id !== null)) return false;
  if (env[HOST_SESSION_ENV] || (typeof input.session_id === "string" && Object.hasOwn(owned, input.session_id))) return true;
  return isManagerAgent(typeof input.agent_type === "string" ? input.agent_type : null, mainAgent);
}

/** Host-owned sessions are checkpointed by the host on `turn_end`; only terminal sessions queue on stop / session-end. */
const isHostOwned = (input: LifecycleInput, env: Env, owned: OwnedMap) =>
  !!env[HOST_SESSION_ENV] || (typeof input.session_id === "string" && Object.hasOwn(owned, input.session_id));

function projectKey(input: LifecycleInput, env: Env): string {
  const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
  if (!cwd) throw new Error("no cwd in hook input and no CLAUDE_PROJECT_DIR");
  return projectKeyOf(cwd);
}

/** Appends one line (< 512 B, O_APPEND, 0600) to brain/queue.jsonl. */
function enqueue(input: LifecycleInput, env: Env, trigger: LifecycleEvent, forced: boolean): void {
  if (typeof input.session_id !== "string" || !SESSION_RE.test(input.session_id)) throw new Error("invalid session_id");
  if (typeof input.transcript_path !== "string" || !input.transcript_path) throw new Error("missing transcript_path");
  const line = { ts: new Date().toISOString(), key: projectKey(input, env), session: input.session_id, transcript_path: input.transcript_path, trigger, ...(forced ? { forced: true } : {}) };
  const text = `${JSON.stringify(line)}\n`;
  if (Buffer.byteLength(text) > QUEUE_LINE_MAX_BYTES) throw new Error(`queue line over ${QUEUE_LINE_MAX_BYTES} bytes`);
  ensureBrainRoot();
  const fd = openSync(brainQueueFile(), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, BRAIN_FILE_MODE);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

const context = (hookEventName: string, text: string) => (text ? JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } }) : "");

/** This session's workers' beats; none when they can't be read (one stderr line). */
function beatsOf(input: LifecycleInput, env: Env): Map<string, Beat> {
  try {
    const key = beatKey(input, env);
    return key ? readBeats(key) : new Map();
  } catch (err) {
    process.stderr.write(`claude-manager hook: worker heartbeats skipped (${(err as Error).message})\n`);
    return new Map();
  }
}

/** After a compaction a manager, or any main session with running workers, is told where it was. */
const resumes = (input: LifecycleInput, env: Env, manager: boolean) => input.source === "compact" && (manager || runningWorkers(beatsOf(input, env), Date.now()).length > 0);

/** After a compaction: the project's notes on where this session was. `carried`: the carry-over stands before it and has the workers and the owner's orders. */
function resumeCapsule(input: LifecycleInput, env: Env, carried: boolean): string {
  const beats = carried ? new Map<string, Beat>() : beatsOf(input, env);
  const now = Date.now();
  let brain = null;
  try {
    brain = readBrain(projectKey(input, env));
  } catch (err) {
    process.stderr.write(`claude-manager hook: brain left out of the resume capsule (${(err as Error).message})\n`);
  }
  const cp = capsuleCheckpoint(input, env);
  return capsule(brain, beats, now, cp && carried ? { ...cp, order: undefined } : cp, channelOf(env, now));
}

/** The host manager's Telegram thread for the capsule; null outside a host manager or when unreadable (one stderr line). */
function channelOf(env: Env, now: number): ChannelMemory | null {
  const id = env[HOST_SESSION_ENV];
  if (!id) return null;
  try {
    return channelMemory(id, now);
  } catch (err) {
    process.stderr.write(`claude-manager hook: Telegram thread left out of the resume capsule (${(err as Error).message})\n`);
    return null;
  }
}

const cwdOf = (input: LifecycleInput, env: Env): string => (typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR ?? "");

/** The Reminders block for this manager's project; a failure leaves it out (one stderr line), never the brain. */
function remindersOf(input: LifecycleInput, env: Env): string {
  try {
    return remindersBlock(cwdOf(input, env));
  } catch (err) {
    process.stderr.write(`claude-manager hook: reminders left out of the session context (${(err as Error).message})\n`);
    return "";
  }
}

/** Events this manager missed while its session was closed; also sets its delivery cursor, so later hooks only see newer ones. */
function eventsOf(input: LifecycleInput, env: Env): string {
  try {
    return typeof input.session_id === "string" ? eventsBlock(input.session_id, cwdOf(input, env)) : "";
  } catch (err) {
    process.stderr.write(`claude-manager hook: events left out of the session context (${(err as Error).message})\n`);
    return "";
  }
}

/** `read()`, or "" with one stderr line when it fails: a broken part never costs the foundation. */
function orNone(what: string, read: () => string): string {
  try {
    return read();
  } catch (err) {
    process.stderr.write(`claude-manager hook: ${what} left out of the start context (${(err as Error).message})\n`);
    return "";
  }
}

/** Who this chat is, with its call name (and the one before it) when the host has a record of it. */
function nameLine(input: LifecycleInput, env: Env): string {
  const id = env[HOST_SESSION_ENV] ?? input.session_id;
  const rec = loadState().managers.find((m) => m.id === id);
  return identityLine({ cwd: cwdOf(input, env), callName: rec?.callName, aliases: rec?.aliases });
}

/**
 * SessionStart `additionalContext`: after a compaction the carry-over, then the brain summary (managers only), then who this session is and the foundation (every main session). The host records `meta.injected` (at the child's init, after this hook ran), so the
 * hook and the host never race on meta.json.
 */
function sessionStart(input: LifecycleInput, env: Env, manager: boolean): string {
  // The feature map and the foundation ride in the protected tail with the identity, so a long brain never cuts them.
  const tail = [manager ? orNone("the feature map", featureMapBlock) : "", orNone("the identity", () => managerIdentity(loadSnapshot(), env)), FOUNDATION].filter(Boolean).join("\n\n");
  const resuming = orNone("the running workers", () => (resumes(input, env, manager) ? "yes" : "")) !== "";
  const lead = [manager ? orNone("the name", () => nameLine(input, env)) : "", ownerLanguageLine(), manager ? ownerAddressLine() : ""].filter(Boolean).join("\n\n");
  // The carry-over is made to fit what the tail and the lead leave, so nothing cuts it: the notes behind it give way.
  const carry = resuming ? orNone("the carry-over", () => carryText(input, env, SESSION_CONTEXT_MAX_CHARS - [tail, lead].reduce((n, t) => n + t.length + BLOCK_GAP.length, 0))) : "";
  return startOutput(startTitle(input, env), fitContext([carry, lead, orNone("the notes", () => startBlocks(input, env, manager, resuming, carry !== ""))], tail));
}

/** What a session start tells beyond the lead and the tail; the size limit cuts its end. After a compaction where it was comes before the notes. */
function startBlocks(input: LifecycleInput, env: Env, manager: boolean, resuming: boolean, carried: boolean): string {
  let summary = "";
  if (manager) {
    const key = projectKey(input, env);
    const view = readBrain(key);
    const source = SOURCES.includes(input.source as string) ? (input.source as InjectSource) : "startup";
    // The carry-over already lists the open requests and questions.
    const lately = latelyFor(cwdOf(input, env), carried ? ["requests", "questions"] : []);
    summary = summaryFor(view, { source, lastInjectedEtag: view.meta.injected?.etag, path: brainFile(key), lately }).slice(0, INJECT_MAX_CHARS);
  }
  const capsuleText = resuming ? resumeCapsule(input, env, carried) : "";
  // Reading the events marks them as told. Behind a carry-over they could be cut off, so the next prompt or tool call brings them (hook.context.ts).
  const events = manager && !carried ? eventsOf(input, env) : "";
  const closed = manager && typeof input.session_id === "string" ? windowsLine(input.session_id, { open: true }) : "";
  return [capsuleText, closed, summary, manager ? remindersOf(input, env) : "", events, manager ? nodesBlock() : "", manager ? feedbackBlock(cwdOf(input, env)) : "", manager ? deviceMapBlock(cwdOf(input, env)) : ""].filter(Boolean).join(BLOCK_GAP);
}

/** The blocks then `tail` (who this session is), within `max`: the blocks are cut to make room, never `tail`. */
export function fitContext(blocks: string[], tail: string, max = SESSION_CONTEXT_MAX_CHARS): string {
  const head = blocks.filter(Boolean).join(BLOCK_GAP);
  if (!tail) return head.slice(0, max);
  const room = max - tail.length - BLOCK_GAP.length;
  return [room > 0 ? head.slice(0, room) : "", tail].filter(Boolean).join(BLOCK_GAP);
}

/**
 * The name the host asked for (SESSION_NAME_ENV), only for the session it started (SESSION_NAME_ID_ENV; a `claude` run from
 * that child's Bash tool inherits the env) and only while the session has none: an owner's /rename is never overwritten.
 */
export function startTitle(input: LifecycleInput, env: Env): string | null {
  const name = env[SESSION_NAME_ENV];
  if (!name || !validSessionName(name) || !input.session_id || input.session_id !== env[SESSION_NAME_ID_ENV]) return null;
  return typeof input.session_title === "string" && input.session_title.trim() ? null : name;
}

/** SessionStart stdout: `additionalContext` and `sessionTitle`, each only when set; "" when neither is. */
function startOutput(title: string | null, text: string): string {
  if (!title) return context("SessionStart", text);
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", ...(text ? { additionalContext: text } : {}), sessionTitle: title } });
}

/** A session the running host owns was opened here too: both write one transcript. Never blocked, only recorded once per start. */
function noteSecondWriter(input: LifecycleInput, env: Env, owned: OwnedMap): void {
  const id = typeof input.session_id === "string" && Object.hasOwn(owned, input.session_id) ? input.session_id : null;
  if (!id || env[HOST_SESSION_ENV] === id || !pidAlive(owned[id]!)) return;
  appendAudit(auditLine({ session_id: id, tool_name: "claude" }, { row: "main", cap: null, rule: "notice:two-writers", decision: "notice" }));
}

const isSubagent = (input: LifecycleInput) => input.agent_id !== undefined && input.agent_id !== null;

/** Config is read only on the rare stale path (once a day), and loaded lazily so every other hook call skips that module cost. */
const autopilotEnabled = async (): Promise<boolean> => (await import("../policy/autopilot.record.ts")).autopilotOn();

/**
 * SessionStart: when housekeeping has not run for 24 h, stamps it first (sessions starting together spawn once) and
 * starts it in the background, unless autopilot is off (then only stamped). One stat on the normal path; never fails the hook.
 */
export async function maybeHousekeep(due: () => boolean = housekeepDue, spawn: () => void = spawnHousekeep, on: () => Promise<boolean> = autopilotEnabled, stamp: () => void = touchHousekeepStamp): Promise<boolean> {
  try {
    if (!due()) return false;
    stamp();
    if (!(await on())) return false;
    spawn();
    return true;
  } catch (err) {
    process.stderr.write(`claude-manager hook session-start: housekeeping not started (${(err as Error).message})\n`);
    return false;
  }
}

/** Stdout for one lifecycle event; throws on any failure (the caller fails open). */
export function handleLifecycle(event: LifecycleEvent, input: LifecycleInput, env: Env, owned: OwnedMap, mainAgent?: string): string {
  if (env[BRAIN_RUN_ENV]) return "";
  if (event === "subagent-start") return context("SubagentStart", spawnContext(input, env, [workerIdentity(loadSnapshot(), input), ownerLanguageLine(), FOUNDATION].filter(Boolean).join("\n")));
  const manager = isManagerSession(input, env, owned, mainAgent);
  if (event === "session-start") {
    if (isSubagent(input)) return "";
    noteSecondWriter(input, env, owned);
    return sessionStart(input, env, manager);
  }
  if (event === "session-end" && !isSubagent(input)) {
    // An owner order lasts until its session ends; prune also sweeps sessions that died without this hook.
    dropOrder(input.session_id);
    pruneOrders();
  }
  if (!manager) return event === "pre-compact" && !isSubagent(input) && runningWorkers(beatsOf(input, env), Date.now()).length ? PRESERVE_INSTRUCTIONS : "";
  if (event === "pre-compact") {
    enqueue(input, env, event, true);
    return preCompactText(input, env, PRESERVE_INSTRUCTIONS);
  }
  if (!isHostOwned(input, env, owned)) enqueue(input, env, event, false);
  return "";
}

const mainOf = (args: string[]) => (args.includes("--main") ? args[args.indexOf("--main") + 1] : undefined);

function ownedOrEmpty(event: string): OwnedMap {
  try {
    return readOwned();
  } catch (err) {
    process.stderr.write(`claude-manager hook ${event}: owned.json unreadable (${(err as Error).name}); treating sessions as terminal\n`);
    return {};
  }
}

/** Stop beats of the workers this session stopped, any main session; a failure is one stderr line and never costs the checkpoint. */
function settle(input: LifecycleInput): void {
  try {
    settleTaskStops(input, process.env);
  } catch (err) {
    process.stderr.write(`claude-manager hook stop: worker stops skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
  }
}

/** A manager's SessionStart: next-session reminders come due and due ones fire (events), so the block and the events are current. Never fails the hook. */
async function prepare(input: LifecycleInput, owned: OwnedMap, mainAgent?: string): Promise<void> {
  try {
    if (isSubagent(input) || !isManagerSession(input, process.env, owned, mainAgent)) return;
    await prepareReminders(cwdOf(input, process.env));
  } catch (err) {
    process.stderr.write(`claude-manager hook session-start: reminders not swept (${(err as Error).message})\n`);
  }
}

/** `claude-manager hook <event> [--main <agent>]`. Always returns 0; on any error prints nothing and one stderr line. */
export async function runLifecycleHook(event: LifecycleEvent, args: string[]): Promise<number> {
  let out = "";
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    if (event === "stop") settle(parsed as LifecycleInput);
    if (event === "session-start" && !isSubagent(parsed as LifecycleInput) && !process.env[BRAIN_RUN_ENV]) await maybeHousekeep();
    if (event === "session-start") await prepare(parsed as LifecycleInput, ownedOrEmpty(event), mainOf(args));
    out = handleLifecycle(event, parsed as LifecycleInput, process.env, ownedOrEmpty(event), mainOf(args));
  } catch (err) {
    out = "";
    // Name only: error messages from JSON.parse can quote the input.
    process.stderr.write(`claude-manager hook ${event}: failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); continuing normally\n`);
  }
  process.stdout.write(out);
  return 0;
}
