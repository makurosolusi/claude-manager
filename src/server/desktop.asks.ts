import { randomUUID } from "node:crypto";
import { ASK_MS, YES_MS, type Ask, type DesktopStatus } from "../desktop/desktop.types.ts";

// The open question to the owner and what his answers still count for. In memory only: a restart forgets every Yes.

export interface Asks {
  open(): Ask | null;
  /** Opens a question; a Yes not used until now is void. */
  ask(q: Omit<Ask, "id" | "at" | "until">): Ask;
  /** Closes the open question with his answer, or "timeout": the agent hears No once, but may ask again at once. */
  settle(answer: boolean | "timeout"): Ask | null;
  /** Closes it without an answer: its agent went away. */
  drop(): Ask | null;
  /** The keys of every Yes that is still good. */
  yes(): Set<string>;
  /** An action is carried out (its own Yes counts once), another agent has the Mac, or the connection is over. The question and a No stay. */
  voidYes(): void;
  /** He refused this very action within ASK_MS. */
  refused(key: string): boolean;
  /** True once after a No or no answer, for the agent that waits on it. */
  tellOnce(agentId: string): boolean;
  notDone(): DesktopStatus["notDone"];
  /** Stop: every Yes and the question go. A No stays. */
  clear(): void;
}

export function createAsks(now: () => number): Asks {
  let open: Ask | null = null;
  let notDone: DesktopStatus["notDone"] = null;
  const good = new Map<string, number>();
  const refused = new Map<string, number>();
  const untold = new Set<string>();

  const prune = (m: Map<string, number>) => {
    for (const [key, until] of m) if (now() >= until) m.delete(key);
    return m;
  };
  const close = () => {
    const was = open;
    open = null;
    return was;
  };

  return {
    open: () => open,
    ask(q) {
      notDone = null;
      good.clear();
      untold.delete(q.agent.id);
      return (open = { ...q, id: randomUUID(), at: now(), until: now() + ASK_MS });
    },
    settle(answer) {
      const q = close();
      if (!q) return q;
      if (answer === true) {
        good.set(q.key, now() + YES_MS);
        return q;
      }
      const again = answer === false ? now() + ASK_MS : null;
      if (again !== null) refused.set(q.key, again);
      untold.add(q.agent.id);
      notDone = { name: q.name, again };
      return q;
    },
    drop: close,
    yes: () => new Set(prune(good).keys()),
    voidYes: () => good.clear(),
    refused: (key) => prune(refused).has(key),
    tellOnce: (agentId) => untold.delete(agentId),
    notDone: () => notDone,
    clear() {
      open = notDone = null;
      good.clear();
      untold.clear();
    },
  };
}
