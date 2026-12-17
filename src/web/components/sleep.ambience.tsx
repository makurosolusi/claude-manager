import { useEffect, useState } from "react";
import { isAsleep } from "@/lib/policy.status.ts";
import { useSleep } from "@/lib/sleep.live.ts";

/** How often the page re-checks that the end of the sleep has not passed (the store itself refreshes on events and every 30 s). */
const TICK_MS = 15_000;

/** True while the owner is asleep; also flips by itself when the end time passes between two reads of the state. */
export function useAsleepNow(): boolean {
  const { state } = useSleep();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(id);
  }, []);
  return isAsleep(state?.sleep, Math.max(now, Date.now()));
}

/** Night mode for the whole page: sets `html[data-sleep]` (sleep.theme.css re-colours the tokens) and draws the stars and moon behind everything, never over a control. */
export function SleepAmbience() {
  const asleep = useAsleepNow();
  useEffect(() => {
    const root = document.documentElement;
    if (asleep) root.setAttribute("data-sleep", "");
    else root.removeAttribute("data-sleep");
    return () => root.removeAttribute("data-sleep");
  }, [asleep]);
  return asleep ? <div aria-hidden data-sleep-sky="" /> : null;
}
