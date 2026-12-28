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

/** A holder idle for IDLE_MS loses the lock to the first in the queue. */
export function createLock(now: () => number = Date.now): Lock {
  let held: { agent: Agent; at: number } | null = null;
  let waiting: Agent[] = [];
  const next = () => {
    const agent = waiting.shift();
    held = agent ? { agent, at: now() } : null;
  };
  const current = () => {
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
      const at = waiting.findIndex((a) => a.id === agent.id);
      return at >= 0 ? at + 1 : waiting.push(agent);
    },
    touch(agent) {
      const h = current();
      if (h?.agent.id === agent.id) h.at = now();
    },
    release(agent) {
      if (current()?.agent.id === agent.id) next();
      else waiting = waiting.filter((a) => a.id !== agent.id);
    },
    holder: () => current()?.agent ?? null,
    queue: () => (current(), [...waiting]),
  };
}
