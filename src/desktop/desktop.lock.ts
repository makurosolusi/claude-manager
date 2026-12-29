import { IDLE_MS, type Agent } from "./desktop.types.ts";

// One agent uses the Mac at a time; the others wait in order. In memory: a dashboard restart frees it.

export interface Lock {
  /** 0 = the agent holds the lock (and it counts as active); n = its place in the queue. */
  take(agent: Agent): number;
  /** The holder is still at work. */
  touch(agent: Agent): void;
  /** Gives the lock up, or leaves the queue. */
  release(agent: Agent): void;
  holder(): Agent | null;
  queue(): Agent[];
}

/** A holder idle for IDLE_MS loses the lock to the first in the queue; a place in the queue ends IDLE_MS after it was last asked for. */
export function createLock(now: () => number = Date.now): Lock {
  type Entry = { agent: Agent; at: number };
  let held: Entry | null = null;
  let waiting: Entry[] = [];
  /** The next one keeps the time it last asked: one that is gone holds the Mac only for the rest of it. */
  const next = () => void (held = waiting.shift() ?? null);
  const current = () => {
    waiting = waiting.filter((w) => now() - w.at < IDLE_MS);
    if (held && now() - held.at >= IDLE_MS) next();
    return held;
  };
  return {
    take(agent) {
      const h = current();
      if (!h || h.agent.id === agent.id) {
        held = { agent, at: now() };
        return 0;
      }
      const at = waiting.findIndex((w) => w.agent.id === agent.id);
      if (at < 0) return waiting.push({ agent, at: now() });
      waiting[at] = { agent, at: now() };
      return at + 1;
    },
    touch(agent) {
      const h = current();
      if (h?.agent.id === agent.id) h.at = now();
    },
    release(agent) {
      if (current()?.agent.id === agent.id) next();
      else waiting = waiting.filter((w) => w.agent.id !== agent.id);
    },
    holder: () => current()?.agent ?? null,
    queue: () => (current(), waiting.map((w) => w.agent)),
  };
}
