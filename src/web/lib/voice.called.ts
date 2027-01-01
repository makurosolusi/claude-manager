// The managers he called by voice from this tab ("hai manager", T-2760). Their answers sound here also with this browser's voice switched
// off, until he writes to them another way or the time is over: the same end as on the host.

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

/** `fn` runs when a manager is called or no longer counts as called. */
export const onCalled = (fn: (called: boolean) => void): void => { changed = fn; };
/** The answers of this manager are wanted aloud. */
export const wasCalled = (managerId: string | undefined): boolean => managerId !== undefined && live(load().get(managerId));
/** Some manager's answers are. */
export const anyCalled = (): boolean => [...load().values()].some(live);
/** The manager he wrote to last in this tab; null before any. */
export const lastWritten = (): string | null => written;

function save(): void {
  for (const [id, at] of load()) if (!live(at)) load().delete(id);
  try { sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(load()))); } catch { /* storage blocked: a reload forgets it */ }
}

/** He wrote to `managerId`: by a call, or any other way, which ends the reading of the call before it. */
export function noteWritten(managerId: string, called: boolean): void {
  written = managerId;
  const was = wasCalled(managerId);
  if (!called && !was) return;
  if (called) load().set(managerId, Date.now());
  else load().delete(managerId);
  save();
  changed(called);
}

/** The voice switch was turned: his newer word. */
export function forgetCalls(): void {
  if (!load().size) return;
  load().clear();
  save();
}

/** Test hook. */
export function resetCalled(): void { calls = new Map(); written = null; }
