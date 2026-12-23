import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SessionData } from "@/components/manager.session.state.tsx";
import type { ActiveData, ChatFacts } from "@/components/workspace.active.data.tsx";
import { COMPOSER_ID } from "@/components/workspace.composer.tsx";
import { standStill, type Stand, type StandAct } from "@/lib/stand.still.ts";
import type { HealthItem } from "../../server/managers.types.ts";

/**
 * The message box's own Send, so his words go with their files and mentions as typed. It is the last button of the box's card
 * (test/web.stand.still.test.ts holds the box to that); `data-` would be better, once the box's own file is free.
 */
function pressSend(): void {
  const buttons = document.getElementById(COMPOSER_ID)?.parentElement?.querySelectorAll("button");
  buttons?.[buttons.length - 1]?.click();
}

/** What keeps this chat standing still, and what the strip's button does about it. */
export function useStandStill(m: NonNullable<SessionData["manager"]>, d: ActiveData, f: ChatFacts): { stand: Stand | null; rest: HealthItem[]; onStand: (act: StandAct) => void } {
  const { s, act, attach, draft, unsent, host, settled } = d;
  const [typed, setTyped] = useState(false);
  // Before the box's own first report (an effect of a child runs first, a layout effect before any of them).
  useLayoutEffect(() => draft.listen((text) => setTyped(text.trim() !== "")), [draft]);
  const words = typed || attach.items.length > 0;
  // He wiped the box (or sent it): nothing is left that was not sent.
  const had = useRef(words);
  useEffect(() => {
    if (had.current && !words && unsent) d.setUnsent(null);
    had.current = words;
  }, [words]);
  // A stopped chat's box takes nothing: it is resumed first, and the words go once it runs.
  const [sendNext, setSendNext] = useState(false);
  useEffect(() => {
    if (!sendNext || (m.status === "exited" && !act.error)) return;
    setSendNext(false);
    if (!act.error) requestAnimationFrame(pressSend);
  }, [sendNext, m.status, act.error]);
  const onStand = (a: StandAct) => {
    if (a.do === "resume") return act.actions.recover("resume", a.note);
    if (m.status !== "exited") return pressSend();
    setSendNext(true);
    act.actions.recover("resume");
  };
  const health = f.budgetStop ? s.health.filter((h) => h.code !== "budget-paused") : s.health;
  const still = standStill({ health, chat: m, startup: !!f.startup, budget: f.budgetStop, sending: f.sending, words, unsent: !!unsent && settled, hostDown: host === "down" || host === "stopped" });
  return { ...still, onStand };
}
