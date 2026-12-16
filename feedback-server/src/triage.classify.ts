export const CATEGORIES = ["bug", "crash", "ui", "perf", "docs", "idea"] as const;
export const PRIORITIES = ["p1", "p2", "p3"] as const;
export type Category = (typeof CATEGORIES)[number];
export type Priority = (typeof PRIORITIES)[number];

/** A stack trace: a JS/Bun `at fn (file:line:col)` frame, a Python traceback header, a Java/Kotlin frame or a panic line. */
export const STACK_TRACE_RE = /^\s*at\s+(?:[\w$.<>]+\s+)?\(?[^\s():]*[./\\][^\s():]*:\d+(?::\d+)?\)?\s*$|Traceback \(most recent call last\)|\bException in thread\b|\bpanic:|\bSIGSEGV\b|\bat [\w$.]+\([\w$]+\.(java|kt):\d+\)/m;

/** Keyword tables, checked top to bottom: the first row that matches decides. Words are matched case-insensitively. */
export const CATEGORY_RULES: readonly { category: Category; re: RegExp }[] = [
  { category: "crash", re: /\b(crash(es|ed|ing)?|segfault|fatal error|core dumped|unhandled (exception|rejection)|freezes?|froze|hangs?)\b/i },
  { category: "perf", re: /\b(slow(er|ly)?|laggy?|performance|high cpu|memory leak|takes (too )?long|timeouts?)\b/i },
  { category: "ui", re: /\b(button|layout|dark mode|theme|font|colou?r|icon|modal|dialog|screen|scroll(bar|ing)?|overflow|alignment|css|ui|ux)\b/i },
  { category: "docs", re: /\b(docs?|documentation|readme|typo|tutorial|guide|example)\b/i },
  { category: "idea", re: /\b(feature request|would be nice|it would be great|please add|support for|suggest(ion)?|wish)\b/i },
  { category: "bug", re: /\b(bug|error|fails?|failed|failing|broken|wrong|doesn'?t work|does not work|not working|exception|regression)\b/i },
];

/** Priority tables, first match wins: p1 for blockers, p2 for things that clearly hurt. Everything else falls to the kind's default. */
export const PRIORITY_RULES: readonly { priority: Priority; re: RegExp }[] = [
  { priority: "p1", re: /\b(crash(es|ed|ing)?|data loss|lost (my )?data|cannot start|can'?t start|won'?t start|security|vulnerab\w*|corrupt\w*)\b/i },
  { priority: "p2", re: /\b(regression|broken|fails?|failed|slow|memory leak|blocker|blocking)\b/i },
];

/** Priority when no keyword decides: bugs are p2, everything else p3. */
const DEFAULT_PRIORITY: Record<string, Priority> = { bug: "p2" };
/** Category when no keyword decides (a question has none). */
const DEFAULT_CATEGORY: Record<string, Category> = { bug: "bug", idea: "idea" };

export interface Guess { category: Category | null; priority: Priority }

/** Guesses category and priority from the report text: a stack trace or the word "crash" is always p1. */
export function classify(kind: string, title: string, body: string): Guess {
  const text = `${title}\n${body}`;
  const trace = STACK_TRACE_RE.test(text);
  const category = trace ? "crash" : (CATEGORY_RULES.find((r) => r.re.test(text))?.category ?? DEFAULT_CATEGORY[kind] ?? null);
  const priority = trace ? "p1" : (PRIORITY_RULES.find((r) => r.re.test(text))?.priority ?? DEFAULT_PRIORITY[kind] ?? "p3");
  return { category, priority };
}
