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

/** Basenames too common to say anything about the task (an unrelated brief names them all the time). */
const GENERIC_BASENAME = /^(?:index|main|mod|types?|utils?|config|setup|readme|changelog|license|package|tsconfig|bun\.lock|\.gitignore)(?:\.[\w.]+)?$/i;
const SAME_TASK_FILES = 2;
const SAME_TASK_JACCARD_WITH_FILE = 0.3;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** False for the pieces of code (`","`, `)`, `\n`, `5`) that older reports saved as edited files. */
const canBeFileName = (base: string): boolean => base.length >= 3 && /\p{L}/u.test(base) && !/["'`()[\]{},\\]/.test(base);

/** How many of the edited files the new brief names: by whole path, or by whole basename (not inside another name); generic basenames never count. */
export function filesNamed(files: string[] | undefined, prompt: string): number {
  return [...new Set(files ?? [])].filter((f) => {
    const base = f.split("/").at(-1) ?? "";
    if (!canBeFileName(base) || GENERIC_BASENAME.test(base)) return false;
    const tail = f.split("/").slice(-2).join("/");
    return [tail, base].some((n) => new RegExp(`(?<![\\w.-])${escape(n)}(?![\\w-]|\\.\\w)`).test(prompt));
  }).length;
}

/** Same task: brief overlap alone, or the brief names two edited files, or one of them with some overlap. */
const sameTask = (t: TrackLine, prompt: string): boolean => {
  const j = t.brief === undefined ? 0 : jaccard(t.brief, prompt);
  const named = filesNamed(t.files, prompt);
  return j >= SAME_TASK_JACCARD || named >= SAME_TASK_FILES || (named >= 1 && j >= SAME_TASK_JACCARD_WITH_FILE);
};

/** Failure lines of `key` within the window, made on a weaker model, that belong to the same task as `prompt`. */
export function sameTaskFailures(key: string, prompt: string, now: number, lines: TrackLine[] = readTrack()): TrackLine[] {
  return lines.filter((t) => t.key === key && t.outcome === "wrong" && WEAKER.includes(modelFamily(t.model)) && now - Date.parse(t.at) < SAME_TASK_MS && sameTask(t, prompt));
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
