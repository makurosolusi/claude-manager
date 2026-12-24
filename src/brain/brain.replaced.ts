import { CliError } from "../cli.error.ts";
import { PROFILE_EXPIRED_MAX, PROFILE_PENDING_MAX, type GlobalBrain, type MemoryItem, type MemorySource } from "./brain.memory.types.ts";
import { isDay, isNoteFrom, isValid } from "./brain.types.ts";

// Since when a global note holds and what replaced it. A replaced note is archived, readable, and can be brought back.

type Facts = Pick<MemoryItem, "since" | "until" | "from">;

/** The fact fields of `i` that are set. */
export const factsOf = ({ since, until, from }: Facts): Facts =>
  ({ ...(since !== undefined ? { since } : {}), ...(until !== undefined ? { until } : {}), ...(from !== undefined ? { from } : {}) });

export function checkFacts({ since, until, from }: Facts): void {
  if (since !== undefined && !isDay(since)) throw new CliError("since must be a real date written as YYYY-MM-DD");
  if (until !== undefined && !isDay(until)) throw new CliError("until must be a real date written as YYYY-MM-DD");
  if (from !== undefined && !isNoteFrom(from)) throw new CliError("from must be inbox#<number>, T-<number> or chat:<session>/<message>");
}

/**
 * Stamps the archived note `old` as replaced by note `by` today. `made` = the notes the replacement created, `proposal` =
 * the candidate the owner approved; bringing `old` back takes those back too.
 */
export function markReplaced(old: MemoryItem, by: string, now: string, made: string[] = [], proposal?: MemoryItem): void {
  old.beforeReplaced = { ...(old.until !== undefined ? { until: old.until } : {}), ...(made.length ? { made } : {}), ...(made.length && proposal ? { proposal } : {}) };
  old.until = now.slice(0, 10);
  old.replacedBy = by;
}

/**
 * Replaces the active global note `id` with note `by`. The owner's takes effect now and returns the archived note. Anyone
 * else's only returns a proposal for his approval: the pending note `by` itself, or a pending copy of the active one.
 */
export function replaceGlobal(b: GlobalBrain, id: string, by: string, actor: "owner" | MemorySource["by"], now: string): MemoryItem {
  const old = b.items.find((i) => i.id === id);
  if (!old) throw new CliError(`no global note ${id}`, 1, "not_found");
  if (by === id) throw new CliError("a note cannot replace itself");
  const active = b.items.find((i) => i.id === by);
  const pending = actor === "owner" ? undefined : b.candidates.find((c) => c.id === by);
  const next = active ?? pending;
  if (!next || !isValid(next, now.slice(0, 10))) throw new CliError("the replacing note must be a current global note");
  if (actor === "owner") {
    b.items = b.items.filter((i) => i !== old);
    b.archived = [...(b.archived ?? []), old];
    markReplaced(old, by, now);
    return old;
  }
  if (pending) {
    if (pending.replaces && pending.replaces !== id) throw new CliError(`proposal ${by} already replaces ${pending.replaces}`);
    return Object.assign(pending, { replaces: id, byClick: true as const });
  }
  const asked = b.candidates.find((c) => c.replaces === id && c.text === next.text);
  if (asked) return asked;
  const proposal: MemoryItem = { id: `g${++b.seq}`, text: next.text, scope: "global", pinned: false, createdAt: now, source: { by: actor }, uses: 0, replaces: id, byClick: true, ...factsOf(next) };
  const over = b.candidates.splice(0, Math.max(0, b.candidates.length + 1 - PROFILE_PENDING_MAX));
  if (over.length) b.expired = [...(b.expired ?? []), ...over.map((c) => ({ ...c, expiredAt: now }))].slice(-PROFILE_EXPIRED_MAX);
  b.candidates.push(proposal);
  return proposal;
}

/**
 * Brings the replaced global note `id` back with the `until` it had before. What the replacement created goes too: an
 * approved proposal waits for the owner again, any other new text moves to the archive.
 */
export function bringBackGlobal(b: GlobalBrain, id: string): MemoryItem {
  const old = b.archived?.find((i) => i.id === id && i.replacedBy);
  if (!old) throw new CliError(`no replaced global note ${id}`, 1, "not_found");
  const { until, made = [], proposal } = old.beforeReplaced ?? {};
  delete old.until;
  delete old.replacedBy;
  delete old.beforeReplaced;
  if (until !== undefined) old.until = until;
  const gone = b.items.filter((i) => made.includes(i.id));
  b.items = [...b.items.filter((i) => !made.includes(i.id)), old];
  b.archived = b.archived!.filter((i) => i !== old);
  if (proposal && gone.length) b.candidates.push({ ...proposal, byClick: true });
  else b.archived.push(...gone);
  return old;
}
