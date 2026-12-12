import { readFileSync } from "node:fs";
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
const watchReason = (kind: string) =>
  `The claude-manager watchdog says: ${WATCH_DRAIN_REASONS[kind] ?? "you look stuck"}. End now: report STATUS PARTIAL with what you finished and what is left.`;

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
/** A workers file is a few ids; anything bigger is not ours, so the drain stays off. */
const STATE_MAX_CHARS = 64 * 1024;
type Env = Record<string, string | undefined>;

/** `host/workers/<managerId>.json` (written by src/host/workers.*): `{ unsafe: string[], drain?: { id, why }[] }`. */
export const workersFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.json`);
/** `host/workers/<managerId>.watch.json` (written by the watchdog, src/supervise/*): `{ drain: { id, kind }[] }`. */
export const watchDrainPath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.watch.json`);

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
  const reason = owner ? (owner.why === "pause" ? DRAIN_PAUSE_REASON : DRAIN_STOP_REASON) : watchReason(String(watch!.kind ?? ""));
  return { decision: "deny", row: "unknown", cap: null, rule: DRAIN_RULE, reason };
}
