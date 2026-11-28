import { closeSync, constants, openSync, writeSync } from "node:fs";
import { brainFile, brainQueueFile, BRAIN_FILE_MODE, ensureBrainRoot } from "../brain/brain.paths.ts";
import { INJECT_MAX_CHARS, summaryFor, type InjectSource } from "../brain/brain.inject.ts";
import { readBrain, writeMeta } from "../brain/brain.store.ts";
import { HOST_SESSION_ENV, readOwned, type OwnedMap } from "../host/host.owned.ts";
import { projectKeyOf } from "../host/pins.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { readStdin } from "./hook.command.ts";

// Fast path like `hook pre-tool-use`: no config store, no sqlite, never the host socket (PLAN/10 §7.4).

interface LifecycleInput extends HookInput {
  source?: unknown;
  transcript_path?: unknown;
}

export type LifecycleEvent = "session-start" | "pre-compact" | "stop" | "session-end";
export const QUEUE_LINE_MAX_BYTES = 512;
/** Env var set on the summarizer's own runs: their lifecycle hooks must do nothing. */
export const BRAIN_RUN_ENV = "CLAUDE_MANAGER_BRAIN_RUN";
/** Plain stdout of PreCompact becomes compaction instructions (code.claude.com/docs/en/hooks). */
export const PRESERVE_INSTRUCTIONS = "Preserve the goal, open tasks, decisions and the current step.";

const SOURCES: readonly string[] = ["startup", "resume", "compact", "fork", "new"];
const SESSION_RE = /^[A-Za-z0-9_-]{1,100}$/;
type Env = Record<string, string | undefined>;

/** Whether this hook call belongs to a manager's main session; summarizer runs and subagents never do. */
export function isManagerSession(input: LifecycleInput, env: Env, owned: OwnedMap, mainAgent?: string): boolean {
  if (env[BRAIN_RUN_ENV] || (input.agent_id !== undefined && input.agent_id !== null)) return false;
  if (env[HOST_SESSION_ENV] || (typeof input.session_id === "string" && Object.hasOwn(owned, input.session_id))) return true;
  return typeof input.agent_type === "string" && (input.agent_type === "manager" || input.agent_type === mainAgent);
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

/** SessionStart `additionalContext` with the brain summary; records `meta.injected` once built. Empty = nothing to say. */
function sessionStart(input: LifecycleInput, env: Env): string {
  const key = projectKey(input, env);
  const view = readBrain(key);
  const source = SOURCES.includes(input.source as string) ? (input.source as InjectSource) : "startup";
  const summary = summaryFor(view, { source, lastInjectedEtag: view.meta.injected?.etag, path: brainFile(key) }).slice(0, INJECT_MAX_CHARS);
  if (!summary) return "";
  try {
    writeMeta(key, { ...view.meta, injected: { etag: view.etag, at: new Date().toISOString() } });
  } catch (err) {
    // The summary is still worth injecting; the next resume just re-injects it.
    process.stderr.write(`claude-manager hook session-start: could not record injection (${(err as Error).message})\n`);
  }
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: summary } });
}

/** Stdout for one lifecycle event; throws on any failure (the caller fails open). */
export function handleLifecycle(event: LifecycleEvent, input: LifecycleInput, env: Env, owned: OwnedMap, mainAgent?: string): string {
  if (!isManagerSession(input, env, owned, mainAgent)) return "";
  if (event === "session-start") return sessionStart(input, env);
  if (event === "pre-compact") {
    enqueue(input, env, event, true);
    return PRESERVE_INSTRUCTIONS;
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

/** `claude-manager hook <event> [--main <agent>]`. Always returns 0; on any error prints nothing and one stderr line. */
export async function runLifecycleHook(event: LifecycleEvent, args: string[]): Promise<number> {
  let out = "";
  try {
    const parsed: unknown = JSON.parse(await readStdin());
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("stdin is not a JSON object");
    out = handleLifecycle(event, parsed as LifecycleInput, process.env, ownedOrEmpty(event), mainOf(args));
  } catch (err) {
    out = "";
    // Name only: error messages from JSON.parse can quote the input.
    process.stderr.write(`claude-manager hook ${event}: failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name}); continuing normally\n`);
  }
  process.stdout.write(out);
  return 0;
}
