import type { CheckpointTrigger, EnqueueInput } from "../brain/brain.checkpoint.ts";
import { BRAIN_KEY_RE } from "../brain/brain.paths.ts";
import { checkQueueLine, type QueueLine } from "../brain/brain.queue.ts";

// The lifecycle hooks' queue lines (brain/queue.jsonl) turned into checkpoint requests for the host brain.

const HOOK_TRIGGERS: Record<string, CheckpointTrigger> = { "pre-compact": "compact", stop: "stop", "session-end": "session_end" };

/** Validates one hook line (it is outside input): the checkpoint request, or null after logging why it was dropped. */
export function hookRequest(l: QueueLine & { key?: unknown }, log: (line: string) => void): EnqueueInput | null {
  const trigger = HOOK_TRIGGERS[l.trigger];
  if (typeof l.key !== "string" || !BRAIN_KEY_RE.test(l.key) || !trigger) {
    log(`brain queue: skipped a line for session ${l.session} (bad key or trigger ${JSON.stringify(l.trigger)})`);
    return null;
  }
  const checked = checkQueueLine(l);
  if ("reason" in checked) {
    log(`brain queue: rejected a line for session ${JSON.stringify(l.session).slice(0, 60)}: ${checked.reason}`);
    return null;
  }
  return { key: l.key, session: l.session, transcriptPath: checked.path, trigger, forced: trigger !== "stop" };
}
