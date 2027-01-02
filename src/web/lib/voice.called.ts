import { earReads, earReadsAny, muteEar, onEarReads, resetReads } from "./wake.reads.ts";

// The managers he called by voice from this tab ("hai manager", T-2760). Their answers sound here also with this browser's voice switched
// off, until he writes to them another way or the time is over: the same end as on the host. So do those the ear reads (T-2782).

/** How long after his last call a manager's answers and reports are still read aloud here. */
export const CALLED_MS = 30 * 60_000;
/** sessionStorage: manager id -> when he called it, so a reload does not lose an answer that is on its way. */
const KEY = "cm.voice.called";

let calls: Map<string, number> | null = null;
let written: string | null = null;
let changed: (called: boolean) => void = () => undefined;

const load = (): Map<string, number> => {
  if (calls) return calls;
  let kept: unknown = null;
  try { kept = JSON.parse(sessionStorage.getItem(KEY) ?? "null"); } catch { /* storage blocked or broken: nothing is remembered */ }
  calls = new Map(Object.entries(kept ?? {}).filter((e): e is [string, number] => typeof e[1] === "number"));
  return calls;
};
const live = (at: number | undefined): boolean => at !== undefined && Date.now() - at < CALLED_MS;

/** `fn` runs when a manager is called or no longer counts as called, and when the ear reads another chat. */
export const onCalled = (fn: (called: boolean) => void): void => { changed = fn; };
onEarReads(() => changed(false));
/** The answers of this manager are wanted aloud. */
export const wasCalled = (managerId: string | undefined): boolean => managerId !== undefined && (live(load().get(managerId)) || earReads(managerId));
/** Some manager's answers are. */
export const anyCalled = (): boolean => [...load().values()].some(live) || earReadsAny();
/** The manager he wrote to last in this tab; null before any. */
export const lastWritten = (): string | null => written;

function save(): void {
  for (const [id, at] of load()) if (!live(at)) load().delete(id);
  try { sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(load()))); } catch { /* storage blocked: a reload forgets it */ }
}

/** He wrote to `managerId`: by a call, or any other way, which ends the reading of the call before it. */
export function noteWritten(managerId: string, called: boolean): void {
  written = managerId;
  if (!called && !live(load().get(managerId))) return;
  if (called) load().set(managerId, Date.now());
  else load().delete(managerId);
  save();
  changed(called);
}

let sent: (managerId: string, text: string) => void = () => undefined;
/** `fn` runs when a message of his has arrived. */
export const onSent = (fn: (managerId: string, text: string) => void): void => { sent = fn; };
export const noteSent = (managerId: string, text: string): void => sent(managerId, text);

/** This browser's voice switch was turned: his newer word, also for the ear. */
export function forgetCalls(on: boolean): void {
  if (!on) muteEar();
  if (!load().size) return;
  load().clear();
  save();
}

/** Test hook. */
export function resetCalled(): void { calls = new Map(); written = null; resetReads(); }
