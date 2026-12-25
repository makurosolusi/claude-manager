// Which part of the data changed, so an open page reads only that. Shared with the page: no node imports here.

export const TOPICS = ["usage", "managers", "config", "tasks", "other"] as const;
export type Topic = (typeof TOPICS)[number];

/** `boot` is new per server process, so counters of different processes are never compared. */
export interface Versions {
  boot: string;
  v: Record<Topic, number>;
}

/** A path gets a topic of its own only when everything it answers from bumps that topic; anything else is "other". */
const PREFIXES: readonly (readonly [string, Topic])[] = [
  ["/api/overview", "usage"],
  ["/api/sessions", "usage"],
  ["/api/projects", "usage"],
  ["/api/roles", "usage"],
  ["/api/live", "usage"],
  ["/api/usage", "usage"],
  ["/api/managers", "managers"],
  ["/api/config", "config"],
  ["/api/tasks", "tasks"],
];

/** Presence heartbeats an idle page keeps sending: they change nothing a page reads, so they must not make it read. */
const QUIET_WRITES: ReadonlySet<string> = new Set(["/api/voice/seen", "/api/update/hold"]);

export function topicOf(path: string): Topic {
  return PREFIXES.find(([p]) => path === p || path.startsWith(`${p}/`))?.[1] ?? "other";
}

const counts: Record<Topic, number> = { usage: 0, managers: 0, config: 0, tasks: 0, other: 0 };
const listeners = new Set<() => void>();
// Made on first use: the page imports this module, and plain http offers no randomUUID.
let boot: string | undefined;

export function bump(t: Topic): void {
  counts[t]++;
  for (const cb of listeners) cb();
}

/** After a write that succeeded. A path without a topic of its own may have changed anything. */
export function bumpWrite(path: string): void {
  const clean = path.replace(/\/+$/, "");
  if (QUIET_WRITES.has(clean)) return;
  const own = topicOf(clean);
  for (const t of own === "other" ? TOPICS : [own, "other" as const]) bump(t);
}

export function versions(): Versions {
  return { boot: (boot ??= crypto.randomUUID()), v: { ...counts } };
}

/** Calls `cb` on every bump (several per change); returns the way to stop. */
export function onBump(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
