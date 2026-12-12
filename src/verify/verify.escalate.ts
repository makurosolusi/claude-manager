import { modelFamily } from "./verify.risk.ts";
import { readTrack } from "./verify.track.ts";
import type { TrackLine } from "./verify.types.ts";

// Escalation (plan §6 P2-D, critic item 8): a brief that already failed twice on a weaker model is not relaunched on it.
// "Same task" = same manager, brief word jaccard >= 0.5 or overlapping edited files, within 24 hours.

export const ESCALATE_FAILURES = 2;
export const SAME_TASK_JACCARD = 0.5;
export const SAME_TASK_MS = 24 * 3600_000;
const WEAKER = ["sonnet", "haiku"];
const WORD_MIN = 3;

const wordsOf = (text: string): Set<string> => new Set(text.toLowerCase().match(new RegExp(`[a-z0-9_]{${WORD_MIN},}`, "g")) ?? []);

/** Jaccard overlap of two texts' words; 0 when either has none. */
export function jaccard(a: string, b: string): number {
  const x = wordsOf(a);
  const y = wordsOf(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

/** True when an edited file is named in the new brief (by its path, or by its basename when that has a dot). */
const filesNamed = (files: string[] | undefined, prompt: string): boolean =>
  (files ?? []).some((f) => prompt.includes(f) || (/\.\w+$/.test(f) && prompt.includes(f.split("/").at(-1)!)));

/** Failure lines of `key` within the window that belong to the same task as `prompt`. */
export function sameTaskFailures(key: string, prompt: string, now: number, lines: TrackLine[] = readTrack()): TrackLine[] {
  return lines.filter((t) => t.key === key && t.outcome === "wrong" && now - Date.parse(t.at) < SAME_TASK_MS
    && ((t.brief !== undefined && jaccard(t.brief, prompt) >= SAME_TASK_JACCARD) || filesNamed(t.files, prompt)));
}

/**
 * The denial for an Agent launch, or null. The model is the launch's `model` input, else the one of the failed reports;
 * only a known weaker family (sonnet, haiku) is denied: an unknown model or `inherit` is let through.
 */
export function escalation(key: string, toolInput: unknown, now = Date.now(), lines: TrackLine[] = readTrack()): string | null {
  const ti = (toolInput && typeof toolInput === "object" ? toolInput : {}) as { prompt?: unknown; model?: unknown };
  const prompt = typeof ti.prompt === "string" ? ti.prompt : "";
  if (!prompt) return null;
  const failures = sameTaskFailures(key, prompt, now, lines);
  const rids = [...new Set(failures.map((t) => t.rid))];
  if (rids.length < ESCALATE_FAILURES) return null;
  const model = typeof ti.model === "string" && ti.model ? ti.model : failures.at(-1)!.model;
  const family = modelFamily(model);
  if (!WEAKER.includes(family)) return null;
  return `This brief already failed ${rids.length} times on ${family} (${rids.slice(-3).join(", ")}). Relaunch it on opus (model: "opus") instead of a weaker model, and say what went wrong in the brief.`;
}
