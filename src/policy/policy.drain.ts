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

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
/** A workers file is a few ids; anything bigger is not ours, so the drain stays off. */
const STATE_MAX_CHARS = 64 * 1024;
type Env = Record<string, string | undefined>;

/** `host/workers/<managerId>.json` (written by src/host/workers.*): `{ unsafe: string[], drain?: { id, why }[] }`. */
export const workersFilePath = (managerId: string) => join(appDir(), "host", "workers", `${managerId}.json`);

/** The `why` of `agentId` in the drain list, or null. Missing file = null; a bad file = null plus one stderr line (fail open). */
function drainWhy(managerId: string, agentId: string): "stop" | "pause" | null {
  let text: string;
  try {
    text = readFileSync(workersFilePath(managerId), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    process.stderr.write(`claude-manager hook: drain check skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return null;
  }
  if (text.length > STATE_MAX_CHARS) return null;
  try {
    const drain = (JSON.parse(text) as { drain?: unknown } | null)?.drain;
    if (!Array.isArray(drain)) return null;
    const hit = drain.find((d) => d && typeof d === "object" && (d as { id?: unknown }).id === agentId) as { why?: unknown } | undefined;
    if (!hit) return null;
    return hit.why === "pause" ? "pause" : "stop";
  } catch (err) {
    process.stderr.write(`claude-manager hook: drain check skipped (${(err as Error).name})\n`);
    return null;
  }
}

/**
 * Deny for a subagent call whose `agent_id` is in its manager's drain list. The manager is the host session env, else
 * `session_id`. Main-session calls (no `agent_id`) are never drained. Never throws.
 */
export function drainResult(input: HookInput, env: Env): PolicyResult | null {
  if (typeof input.agent_id !== "string" || !input.agent_id) return null;
  const managerId = env[HOST_SESSION_ENV] || input.session_id;
  if (typeof managerId !== "string" || !ID_RE.test(managerId)) return null;
  const why = drainWhy(managerId, input.agent_id);
  if (!why) return null;
  return { decision: "deny", row: "unknown", cap: null, rule: DRAIN_RULE, reason: why === "pause" ? DRAIN_PAUSE_REASON : DRAIN_STOP_REASON };
}
