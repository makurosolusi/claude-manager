import { BRAIN_NOTICE, MODEL_TAG } from "../brain/brain.inject.ts";
import { pendingTag } from "../brain/brain.pending.ts";
import { sanitizeText } from "../brain/brain.text.ts";
import type { Brain, BrainItem } from "../brain/brain.types.ts";
import { jaccard } from "../verify/verify.escalate.ts";
import type { ChannelMemory } from "../telegram/telegram.memory.ts";
import type { CheckpointView } from "./state.checkpoint.ts";
import { workerHealth, type Beat } from "./heartbeat.ts";

// What a main session needs right after a compaction, built live at SessionStart (nothing is stored).

export const CAPSULE_MAX = 3000;
/** Share of the capsule the workers may take; the rest is the brain's. */
const WORKERS_MAX = 1800;
const MS_PER_MIN = 60_000;
/** A brain task this much like a checkpoint task is the same task. */
const DUP_OVERLAP = 0.8;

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

/** Brain task lines most like the checkpoint's open tasks first (newest first among equals); a line that restates one is dropped. */
export function rankByOverlap(items: BrainItem[], open: string[]): BrainItem[] {
  const score = (i: BrainItem) => Math.max(0, ...open.map((t) => jaccard(i.text, t)));
  return items.toReversed().map((i) => ({ i, s: score(i) })).filter((x) => x.s < DUP_OVERLAP).sort((a, b) => b.s - a.s).map((x) => x.i);
}

/** The last channel and the last Telegram exchanges, oldest first; none without a Telegram exchange. */
function channelLines(ch: ChannelMemory | null, now: number): string[] {
  if (!ch?.lastAt) return [];
  const where = ch.followed ? "your final message of each turn still goes back to that chat" : "the thread has ended; answer him where he writes next";
  const head = `- Last channel: Telegram, the paired owner on his phone (last exchange ${Math.floor((now - ch.lastAt) / MS_PER_MIN)} min ago); ${where}.`;
  return [head, ...ch.exchanges.map((x) => `- ${x.from === "owner" ? "Owner" : "You"}: ${sanitizeText(x.text)}`)];
}

const note = (i: BrainItem) => `- ${i.text}${i.src === "owner" ? "" : ` ${MODEL_TAG}`}${pendingTag(i.text, i.at)}`;
const newestFirst = (items: BrainItem[]) => items.toReversed().map(note);

/**
 * Goal, open tasks and decisions (newest first), running workers and their directories; "" when there is nothing. With a
 * checkpoint (after a compaction) its pending verifications and open tasks come first and the brain's tasks follow ranked by overlap with them.
 */
export function capsule(brain: Brain | null, beats: ReadonlyMap<string, Beat>, now: number, cp: CheckpointView | null = null, ch: ChannelMemory | null = null): string {
  const workers = runningWorkers(beats, now).sort(([, a], [, b]) => b.ts - a.ts);
  const rows = workers.map(([id, b]) => `- ${id} (${sanitizeText(b.type)}), idle ${Math.floor(workerHealth(b, now).idleMs / MS_PER_MIN)} min`);
  const dirs = [...new Set(workers.flatMap(([, b]) => (b.cwd ? [`- ${sanitizeText(b.cwd)}`] : [])))];
  const running = block("Running workers", rows, WORKERS_MAX / 2) + block("Their directories", dirs, WORKERS_MAX / 2);
  const s = brain?.sections;
  let out = `# Where you were (claude-manager, after a compaction)\n${BRAIN_NOTICE}`;
  const head = out.length;
  const open = cp?.openTasks ?? [];
  const sections: (readonly [string, string[]])[] = [
    ["Latest owner order", cp?.order ? [`- ${sanitizeText(cp.order)}`] : []],
    ["Owner channel", channelLines(ch, now)],
    ["Open promises to the owner on Telegram (send each result there)", (ch?.promises ?? []).map((p) => `- ${sanitizeText(p)}`)],
    ["Pending verifications (clear or label [unverified r-…])", (cp?.pendingVerifications ?? []).map((r) => `- ${r}`)],
    ["Open tasks (checkpoint)", open.map((t) => `- ${sanitizeText(t)}`)],
    ...(s ? ([["Goal", s.goal.map(note)], ["Open tasks", open.length ? rankByOverlap(s.tasks, open).map(note) : newestFirst(s.tasks)], ["Decisions", newestFirst(s.decisions)]] as const) : []),
  ];
  for (const [title, lines] of sections) out += block(title, lines, CAPSULE_MAX - running.length - out.length);
  out += running;
  return out.length > head ? out : "";
}
