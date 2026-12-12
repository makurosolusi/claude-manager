import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import type { HookInput, PolicyResult } from "./policy.types.ts";

// Drain stop (v0.6.2): a PTY worker the owner stopped or paused gets every tool call denied until it ends with a report.
// Hook fast path: one sync read, light imports (the writer, src/host/workers.*, is not imported here).

export const DRAIN_RULE = "worker:drain";
export const DRAIN_STOP_REASON =
  "claude-manager: the owner stopped you. End now with a short report: what you finished, what is left, anything half-done.";
export const DRAIN_PAUSE_REASON = "claude-manager: the owner paused you; end now with a short report so it can resume.";
/** The watchdog's drain (its first auto-act): what it saw, by kind; the file names the kind, never free text. */
export const WATCH_DRAIN_REASONS: Readonly<Record<string, string>> = {
  polling: "stop polling",
  overtime: "you are far past your time cap with no progress",
  "over-budget": "you are past twice your token budget",
};
/** The one-shot deny of loop 1 and 2: the worker is looping and must re-plan; the next call goes through. */
export const LOOP_REPLAN_REASON =
  "claude-manager: you are going in circles (many steps with nothing new). Stop and re-plan: write a new PLAN/EXPECT that changes your approach, then continue.";
const LOOP_ONE_SHOT = /^loop:[12]$/;
const watchReason = (kind: string) =>
  LOOP_ONE_SHOT.test(kind) ? LOOP_REPLAN_REASON : `The claude-manager watchdog says: ${WATCH_DRAIN_REASONS[kind] ?? "you look stuck"}. End now: report STATUS PARTIAL with what you finished and what is left.`;

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
/** A workers file is a few ids; anything bigger is not ours, so the drain stays off. */
const STATE_MAX_CHARS = 64 * 1024;
type Env = Record<string, string | undefined>;

/** `host/workers/<managerId>.json` (written by src/host/workers.*): `{ unsafe: string[], drain?: { id, why }[] }`. */
export const workersFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.json`);
/** `host/workers/<managerId>.watch.json` (written by the watchdog, src/supervise/*): `{ drain: { id, kind }[] }`. */
export const watchDrainPath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.watch.json`);

/** The ack file of a one-shot deny: whoever creates it first (O_EXCL) gives the deny; every other call passes. */
const loopAckPath = (managerId: string, agentId: string, kind: string) => join(appDir(), "host", "workers", "loop-acks", `${managerId}.${agentId}.${kind.slice(-1)}`);

/** Forgets the ack of a one-shot deny, so the host can arm it again (a restarted watchdog counts loops from 1). Never throws. */
export function resetLoopAck(managerId: string, agentId: string, kind: string): void {
  if (LOOP_ONE_SHOT.test(kind) && ID_RE.test(agentId)) rmSync(loopAckPath(managerId, agentId, kind), { force: true });
}

/** True for the one call that creates the ack; false when it exists, and on any other error (fail open: no deny). */
function claimOnce(path: string): boolean {
  try {
    mkdirSync(join(path, ".."), { recursive: true });
    closeSync(openSync(path, "wx"));
    return true;
  } catch {
    return false; // EEXIST = already denied once; anything else must not block the worker
  }
}

/** The drain-list entry of `agentId` in the file at `path`, or null. A missing or bad file = null (fail open). */
function drainEntry(path: string, agentId: string): { why?: unknown; kind?: unknown } | null {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err; // the hook goes on without the drain
  }
  if (text.length > STATE_MAX_CHARS) return null;
  try {
    const drain = (JSON.parse(text) as { drain?: unknown } | null)?.drain;
    if (!Array.isArray(drain)) return null;
    return (drain.find((d) => d && typeof d === "object" && (d as { id?: unknown }).id === agentId) as { why?: unknown; kind?: unknown } | undefined) ?? null;
  } catch {
    return null; // a torn file: the host rewrites it
  }
}

/**
 * Deny for a subagent call whose `agent_id` is in its manager's drain list (the owner's first, then the watchdog's). The
 * manager is the host session env, else `session_id`. Main-session calls (no `agent_id`) are never drained.
 */
export function drainResult(input: HookInput, env: Env): PolicyResult | null {
  if (typeof input.agent_id !== "string" || !input.agent_id) return null;
  const managerId = env[HOST_SESSION_ENV] || input.session_id;
  if (typeof managerId !== "string" || !ID_RE.test(managerId)) return null;
  const owner = drainEntry(workersFilePath(managerId), input.agent_id);
  const watch = owner ? null : drainEntry(watchDrainPath(managerId), input.agent_id);
  if (!owner && !watch) return null;
  if (!owner && LOOP_ONE_SHOT.test(String(watch!.kind)) && !claimOnce(loopAckPath(managerId, input.agent_id, String(watch!.kind)))) return null;
  const reason = owner ? (owner.why === "pause" ? DRAIN_PAUSE_REASON : DRAIN_STOP_REASON) : watchReason(String(watch!.kind ?? ""));
  return { decision: "deny", row: "unknown", cap: null, rule: DRAIN_RULE, reason };
}
