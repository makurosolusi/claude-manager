import type { Box } from "./rec.place.ts";

// What the parts of the recorder's UI must know of each other: where a new recording was started from (the pill flies out of that button),
// and whether the big recorder of the open note is on screen (the pill is small meanwhile).

export function createStage() {
  let from: Box | null = null;
  let held = false;
  let big = false;
  const subs = new Set<() => void>();
  const tell = () => subs.forEach((f) => f());
  return {
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    /** A recording is about to start from the button at `at`: the pill waits until its dialog is closed. */
    hold(at: Box): void { from = at; held = true; tell(); },
    /** The dialog is closed: the pill may fly. */
    go(): void { held = false; tell(); },
    /** The recording did not start. */
    drop(): void { from = null; held = false; tell(); },
    held: () => held,
    /** Where to fly from, for the first who asks; null after that and after a reload. */
    takeFrom(): Box | null { const at = from; from = null; return at; },
    setBig(on: boolean): void { if (big !== on) { big = on; tell(); } },
    big: () => big,
  };
}

/** The one stage of this tab. */
export const stage = createStage();
