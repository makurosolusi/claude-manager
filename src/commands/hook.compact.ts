import { runningWorkers } from "../policy/resume.capsule.ts";
import { sanitizeText } from "../brain/brain.text.ts";
import { withoutBriefing } from "../control/message.mark.ts";
import { markedPct } from "../policy/context.nudge.ts";
import { beatKey, readBeats, type Beat } from "../policy/heartbeat.ts";
import type { HookInput } from "../policy/policy.types.ts";
import { checkpointText, lastOrder, readCheckpoint, snapshot, type CheckpointView } from "../policy/state.checkpoint.ts";
import { projectKeyOf } from "../host/pins.ts";

// Compaction handling of the lifecycle hook (kept out of hook.lifecycle.ts, which is over its size): PreCompact writes the
// deterministic checkpoint and prints it; SessionStart(compact) reads it back for the resume capsule. Fail-open: a
// failure is one stderr line and the hook goes on without the checkpoint.

type Env = Record<string, string | undefined>;
type Input = HookInput & { transcript_path?: unknown; cwd?: unknown };

const note = (what: string, err: unknown) => process.stderr.write(`claude-manager hook: ${what} (${(err as Error).message})\n`);

function beatsOf(input: Input, env: Env): Map<string, Beat> {
  const key = beatKey(input, env);
  return key ? readBeats(key) : new Map();
}

/** PreCompact stdout: the compaction instructions, then the checkpoint (written now) with the running workers, at most 2000 characters of it. */
export function preCompactText(input: Input, env: Env, preserve: string, now = Date.now()): string {
  try {
    const key = beatKey(input, env);
    const pct = key ? (markedPct(key) ?? 0) : 0;
    const cp = snapshot(input, env, pct, "deterministic", now);
    if (!cp) return preserve;
    const workers = runningWorkers(beatsOf(input, env), now).map(([id, b]) => `${id} (${sanitizeText(b.type)})`);
    const text = checkpointText({ ...cp, order: lastOrder(input.transcript_path as string | undefined, withoutBriefing) }, workers);
    return text ? `${preserve}\n\n${text}` : preserve;
  } catch (err) {
    note("checkpoint left out of PreCompact", err);
    return preserve;
  }
}

/** The checkpoint (with the latest owner order) of this session's project for the resume capsule; null when there is none, it is another session's, or it cannot be read. */
export function capsuleCheckpoint(input: Input, env: Env): CheckpointView | null {
  try {
    const cwd = typeof input.cwd === "string" && input.cwd ? input.cwd : env.CLAUDE_PROJECT_DIR;
    if (!cwd) return null;
    const cp = readCheckpoint(projectKeyOf(cwd));
    return cp && cp.session === input.session_id ? { ...cp, order: lastOrder(input.transcript_path as string | undefined, withoutBriefing) } : null;
  } catch (err) {
    note("checkpoint left out of the resume capsule", err);
    return null;
  }
}
