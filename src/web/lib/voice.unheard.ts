import { useSyncExternalStore } from "react";
import { words } from "../../lang/lang.ts";

// The dashboard server's sign that this page reads replies aloud where he does not hear them (`vunheard`), and the line that says so.

const SAY = words(
  { unheard: "You hear this at the computer you are watching, not where you are. Open the dashboard on your own computer to hear it there." },
  { unheard: "Suaranya keluar di komputer yang sedang Anda tonton, bukan di tempat Anda. Buka dashboard di komputer Anda sendiri supaya terdengar di sana." },
);

let on = false;
let dismissed = false; // until the sign goes off and on again
const listeners = new Set<() => void>();
const emit = () => { for (const fn of [...listeners]) fn(); };
const subscribe = (fn: () => void) => { listeners.add(fn); return () => void listeners.delete(fn); };
const shows = () => on && !dismissed;

export function setUnheard(next: boolean): void {
  if (next === on) return;
  on = next;
  dismissed = false;
  emit();
}
function dismiss(): void {
  dismissed = true;
  emit();
}

/** The line to show over the message box, or null. */
export function useUnheard(): { text: string; href: null; onDismiss: () => void } | null {
  return useSyncExternalStore(subscribe, shows, shows) ? { text: SAY().unheard, href: null, onDismiss: dismiss } : null;
}
