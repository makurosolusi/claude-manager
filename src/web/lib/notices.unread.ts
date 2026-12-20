// When this browser last showed notices. Looking at the first page of "What happened" reads them.

const KEY = "cm.notices.seen";
const DAY_MS = 86_400_000;
const listeners = new Set<() => void>();
let memory: string | null = null; // used while the browser's storage is blocked

/** Time of the newest notice this browser showed; before the first look, a day ago. */
export function seenAt(now = Date.now()): string {
  try {
    memory = localStorage.getItem(KEY) ?? memory;
  } catch {
    // storage blocked: the memory copy is all there is
  }
  return memory ?? new Date(now - DAY_MS).toISOString();
}

export function markSeen(ts: string): void {
  if (memory !== null && ts <= seenAt()) return;
  memory = ts;
  try {
    localStorage.setItem(KEY, ts);
  } catch {
    // storage blocked: read again after a reload
  }
  for (const fn of listeners) fn();
}
