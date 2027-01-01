import { ManagersApiError, NotConfirmedError, sendUntilLanded } from "@/lib/managers.client.ts";

// His words after "hai manager" (T-2760) while the dashboard does not answer. He may not be looking at the screen, so nobody is there to
// press "try again": they are asked for again until they arrive, and they are kept in this browser, so a reload does not end that.

/** `uuid`: the host answers a second ask under it from its ledger, not with a second turn. */
export interface Unsent { id: string; text: string; uuid: string; context?: string; /** They end with the ref line of their uuid (workspace.client.ts). */ named?: boolean; /** When he said it (ms). */ at: number }

/** localStorage: what is on its way. */
export const UNSENT_KEY = "cm.wake.unsent";
/** Older words may not fit any more: they are not sent without him. */
export const CALL_TRIES_MS = 10 * 60_000;
/** After 1 s, 2 s, then every 3 s. */
const againIn = (i: number): number => Math.min(i + 1, 3) * 1000;

let memory: Unsent[] | null = null; // storage can be off or full
function read(): Unsent[] {
  if (memory) return memory;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(UNSENT_KEY) ?? "[]");
    return Array.isArray(kept) ? kept.filter((w): w is Unsent => typeof w?.id === "string" && typeof w.text === "string" && typeof w.uuid === "string" && typeof w.at === "number") : [];
  } catch {
    return [];
  }
}
function write(list: Unsent[]): void {
  try {
    if (list.length) localStorage.setItem(UNSENT_KEY, JSON.stringify(list)); else localStorage.removeItem(UNSENT_KEY);
    memory = null;
  } catch (err) {
    console.warn("[wake] words on their way are kept until this page closes only", err);
    memory = list;
  }
}

/** What an earlier page could not send, the oldest first. */
export const unsentCalls = (): Unsent[] => read().sort((a, b) => a.at - b.at);

/** Takes `uuid` off the list; false: another tab was first, and keeps the words where he finds them. */
export function dropUnsent(uuid: string): boolean {
  const all = read();
  const rest = all.filter((w) => w.uuid !== uuid);
  if (rest.length === all.length) return false;
  write(rest);
  return true;
}

/** They go in the order he said them. */
let before: Promise<unknown> = Promise.resolve();
/** Tests only: nothing is on its way. */
export function resetUnsent(): void { memory = null; before = Promise.resolve(); }

/** Runs `go` (a send under `w.uuid`) until it has an answer. After a failure the words stay on the list: who tells him calls `dropUnsent`. */
export function sendCalled<T>(w: Unsent, go: () => Promise<T>): Promise<T> {
  write([...read().filter((x) => x.uuid !== w.uuid), w]);
  const inTime = () => Date.now() < w.at + CALL_TRIES_MS;
  const run = before.then(async () => {
    if (!inTime()) throw new NotConfirmedError({ cause: new ManagersApiError("POST", "messages", 0, "") });
    const r = await sendUntilLanded(go, (i) => (inTime() ? againIn(i) : undefined));
    dropUnsent(w.uuid);
    return r;
  });
  before = run.catch(() => undefined);
  return run;
}
