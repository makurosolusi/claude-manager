// When is a project using far more tokens than usual, and why. Pure rules over one project's last hour and its busy hours
// of the last week; the host reads the rows (host/token.tick.ts).

/** One request of the last hour. `chat` is the manager's or chat's session, or the helper's own id. */
export interface Call { chat: string; helper: boolean; ts: number; model: string; context: number; cacheRead: number; cacheWrite: number; cost: number }

export type Cause = "context" | "rewritten" | "expensive" | "helpers";

export interface Numbers {
  hourUsd: number;
  /** The median busy hour; null with too few busy hours to say. */
  usualUsd: number | null;
  busyHours: number;
  /** The largest chat's average context over its last calls. */
  contextTokens: number;
  rewrites: number;
  /** Shares of the hour's cost, 0 to 1. */
  rewrittenShare: number;
  expensiveShare: number;
  helpers: number;
}

export const USUAL_TIMES = 3;
export const BUSY_HOURS_MIN = 20;
export const CONTEXT_LIMIT = 250_000;
const CONTEXT_CALLS = 20;
/** Fewer calls than this say nothing about a chat's average. */
const CONTEXT_CALLS_MIN = 10;
/** An hour cheaper than this is not worth a word, however quiet the usual one is. */
const USUAL_FLOOR_USD = 5;
/** A call that read almost nothing from the cache and wrote a lot sent the whole chat again. */
const REWRITE_READ_MAX = 50_000;
const REWRITE_WRITE_MIN = 100_000;
const EXPENSIVE_MODEL = /opus|fable/i;
/** Each cause's value at which it counts as large; the cause named is the one furthest along its own measure. */
const LARGE: Record<Cause, (n: Numbers) => number> = {
  context: (n) => n.contextTokens / CONTEXT_LIMIT,
  rewritten: (n) => n.rewrittenShare / 0.25,
  expensive: (n) => n.expensiveShare / 0.5,
  helpers: (n) => n.helpers / 5,
};

const sum = (list: readonly Call[]) => list.reduce((s, c) => s + c.cost, 0);

function median(list: readonly number[]): number {
  const s = [...list].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1]! + s[s.length >> 1]!) / 2;
}

function largestContext(hour: readonly Call[]): number {
  const chats = Map.groupBy(hour, (c) => c.chat);
  let largest = 0;
  for (const list of chats.values()) {
    if (list.length < CONTEXT_CALLS_MIN) continue;
    const last = [...list].sort((a, b) => b.ts - a.ts).slice(0, CONTEXT_CALLS);
    largest = Math.max(largest, Math.round(last.reduce((s, c) => s + c.context, 0) / last.length));
  }
  return largest;
}

/** `busy` is the cost of each busy hour before the last one. Null while nothing is out of the ordinary. */
export function judge(hour: readonly Call[], busy: readonly number[]): { cause: Cause; numbers: Numbers } | null {
  const hourUsd = sum(hour);
  const usualUsd = busy.length >= BUSY_HOURS_MIN ? median(busy) : null;
  const contextTokens = largestContext(hour);
  const overUsual = usualUsd !== null && hourUsd >= USUAL_FLOOR_USD && hourUsd >= USUAL_TIMES * usualUsd;
  if (!overUsual && contextTokens <= CONTEXT_LIMIT) return null;
  const rewritten = hour.filter((c) => c.cacheRead < REWRITE_READ_MAX && c.cacheWrite > REWRITE_WRITE_MIN);
  const share = (list: readonly Call[]) => (hourUsd ? sum(list) / hourUsd : 0);
  const numbers: Numbers = {
    hourUsd, usualUsd, busyHours: busy.length, contextTokens,
    rewrites: rewritten.length,
    rewrittenShare: share(rewritten),
    expensiveShare: share(hour.filter((c) => EXPENSIVE_MODEL.test(c.model))),
    helpers: new Set(hour.filter((c) => c.helper).map((c) => c.chat)).size,
  };
  const [cause] = (Object.keys(LARGE) as Cause[]).sort((a, b) => LARGE[b](numbers) - LARGE[a](numbers));
  return { cause: cause!, numbers };
}
