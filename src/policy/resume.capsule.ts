import { BRAIN_NOTICE, MODEL_TAG } from "../brain/brain.inject.ts";
import { sanitizeText } from "../brain/brain.text.ts";
import type { Brain, BrainItem } from "../brain/brain.types.ts";
import { workerHealth, type Beat } from "./heartbeat.ts";

// What a main session needs right after a compaction, built live at SessionStart (nothing is stored).

export const CAPSULE_MAX = 3000;
/** Share of the capsule the workers may take; the rest is the brain's. */
const WORKERS_MAX = 1800;
const MS_PER_MIN = 60_000;

export const runningWorkers = (beats: ReadonlyMap<string, Beat>, now: number): [string, Beat][] =>
  [...beats].filter(([, b]) => !["done", "ended"].includes(workerHealth(b, now).state));

/** A heading and as many lines as fit `room`, with a count of the ones left out. */
function block(title: string, lines: string[], room: number): string {
  if (!lines.length) return "";
  let out = `\n## ${title}`;
  const tail = (n: number) => `\n(${n} more)`;
  for (const [i, l] of lines.entries()) {
    const left = lines.length - i;
    if (out.length + l.length + 1 + (left > 1 ? tail(left - 1).length : 0) > room) return i ? out + tail(left) : "";
    out += `\n${l}`;
  }
  return out;
}

const note = (i: BrainItem) => `- ${i.text}${i.src === "owner" ? "" : ` ${MODEL_TAG}`}`;
const newestFirst = (items: BrainItem[]) => items.toReversed().map(note);

/** Goal, open tasks and decisions (newest first), running workers and their directories; "" when there is nothing. */
export function capsule(brain: Brain | null, beats: ReadonlyMap<string, Beat>, now: number): string {
  const workers = runningWorkers(beats, now).sort(([, a], [, b]) => b.ts - a.ts);
  const rows = workers.map(([id, b]) => `- ${id} (${sanitizeText(b.type)}), idle ${Math.floor(workerHealth(b, now).idleMs / MS_PER_MIN)} min`);
  const dirs = [...new Set(workers.flatMap(([, b]) => (b.cwd ? [`- ${sanitizeText(b.cwd)}`] : [])))];
  const running = block("Running workers", rows, WORKERS_MAX / 2) + block("Their directories", dirs, WORKERS_MAX / 2);
  const s = brain?.sections;
  let out = `# Where you were (claude-manager, after a compaction)\n${BRAIN_NOTICE}`;
  const head = out.length;
  for (const [title, lines] of s ? ([["Goal", s.goal.map(note)], ["Open tasks", newestFirst(s.tasks)], ["Decisions", newestFirst(s.decisions)]] as const) : []) {
    out += block(title, lines, CAPSULE_MAX - running.length - out.length);
  }
  out += running;
  return out.length > head ? out : "";
}
