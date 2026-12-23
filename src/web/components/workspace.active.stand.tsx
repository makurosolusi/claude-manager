import { useEffect, useMemo, useRef, useState } from "react";
import type { SessionData } from "@/components/manager.session.state.tsx";
import type { ActiveData, ChatFacts } from "@/components/workspace.active.data.tsx";
import type { BoxState, OutsideSend } from "@/components/workspace.composer.tsx";
import { standStill, type Stand, type StandAct } from "@/lib/stand.still.ts";
import type { HealthItem } from "../../server/managers.types.ts";

/** What stands over the box, and `box`: how the strip's Send reaches the box's own (hand it to WorkspaceComposer as `outside`). */
interface StandStill {
  stand: Stand | null; rest: HealthItem[]; onStand: (act: StandAct) => void;
  /** Send was pressed and the chat is still coming up. */
  comingUp: boolean;
  /** Why the box cannot send what it holds. */
  why: string | null;
  box: OutsideSend;
}

/** What keeps this chat standing still, and what the strip's button does about it. */
export function useStandStill(m: NonNullable<SessionData["manager"]>, d: ActiveData, f: ChatFacts): StandStill {
  const { s, act, draft, unsent, host, settled } = d;
  const [{ holds, why }, onState] = useState<BoxState>({ holds: false, why: null });
  const send = useRef<(() => boolean) | null>(null);
  const box = useMemo(() => ({ send, onState }), []);
  /**
   * A stopped chat's box takes nothing: it is resumed first, and the words go once it runs. `exit` tells a chat that came up and stopped
   * again from one that is still coming up; "left": they did not go after all, and only his next press sends them.
   */
  const [next, setNext] = useState<{ exit: string | undefined } | "left" | null>(null);
  const waits = next !== null && next !== "left";
  /** Set at the press itself: a second one before the next drawing resumes nothing. */
  const asked = useRef(false);
  const end = (went: boolean) => { asked.current = false; setNext(went ? null : "left"); };
  // He wiped the box (or sent it): nothing is left that was not sent.
  const had = useRef(holds);
  useEffect(() => {
    if (had.current && !holds) {
      if (unsent) d.setUnsent(null);
      end(true);
    }
    had.current = holds;
  }, [holds]);
  useEffect(() => {
    if (!waits || act.busy === "recover") return;
    if (act.error || (m.status === "exited" && m.exit?.at !== next.exit)) end(false);
    else if (m.status !== "exited") end(send.current?.() ?? false);
  }, [next, m.status, m.exit?.at, act.busy, act.error]);
  // He writes on: half a sentence never goes by itself.
  useEffect(() => (waits ? draft.listen(() => end(false)) : undefined), [waits, draft]);
  const onStand = (a: StandAct) => {
    if (a.do === "resume") return act.actions.recover("resume", a.note);
    if (m.status !== "exited") return void send.current?.();
    if (asked.current) return;
    asked.current = true;
    setNext({ exit: m.exit?.at });
    // Without its note: the host puts what happened in front of his words, in the same turn.
    act.actions.recover("resume");
  };
  const health = f.budgetStop ? s.health.filter((h) => h.code !== "budget-paused") : s.health;
  const still = standStill({ health, chat: m, startup: !!f.startup, budget: f.budgetStop, sending: f.sending, words: holds, unsent: next === "left" || (!!unsent && settled), hostDown: host === "down" || host === "stopped" });
  return { ...still, onStand, comingUp: waits, why, box };
}
