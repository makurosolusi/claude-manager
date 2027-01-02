import { isConversationOn } from "./conversation.lock.ts";
import { inTurn, putReplies } from "./voice.replies.ts";

// The ear's switch-offs (T-2789). One that fails is owed: it is tried again until it arrives, also by the next page, or until somebody wants
// that speaker on. Otherwise a speaker stays lit that nobody asked for, and the ear would later take it for his own.

/** localStorage: the switch-offs that did not arrive yet, newest last. */
export const OWED_KEY = "cm.wake.owed";
interface Owed { id: string; soft: boolean }
const OWED_MAX = 8;
const AGAIN_MS = [2000, 4000, 8000, 16_000, 32_000];

export type Later = (fn: () => void, ms: number) => () => void;
const LATER: Later = (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); };

let memory = "[]"; // where storage is blocked
let later = LATER;
let cancel: (() => void) | null = null;
/** The switch-off on its way for each chat; gone once it is answered, or no longer wanted. */
const going = new Map<string, symbol>();

/** Always read anew: another tab may have taken one out. */
function owed(): Owed[] {
  let text: string | null = memory;
  try { text = localStorage.getItem(OWED_KEY); } catch { /* storage can be off in private modes: this tab remembers */ }
  try {
    const list = JSON.parse(text ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((e): e is Owed => typeof e?.id === "string" && typeof e.soft === "boolean") : [];
  } catch { return []; } // not ours: as if there were none
}
function keep(list: Owed[]): void {
  memory = JSON.stringify(list.slice(-OWED_MAX));
  try { if (list.length) localStorage.setItem(OWED_KEY, memory); else localStorage.removeItem(OWED_KEY); } catch { /* as above */ }
}
function forgive(id: string): boolean {
  const list = owed(), rest = list.filter((e) => e.id !== id);
  if (rest.length === list.length) return false;
  keep(rest);
  return true;
}

/** That speaker may be on from now: no switch-off of before is tried again. True when one was on its way or owed. */
export function take(id: string): boolean {
  const went = going.delete(id);
  return forgive(id) || went;
}

/** False when it failed and nothing newer happened to that speaker. */
async function ask(id: string, soft: boolean): Promise<boolean> {
  const mine = Symbol(id);
  going.set(id, mine);
  let ok = true;
  try { await putReplies(id, false, soft); } catch (err) {
    ok = false;
    console.warn(`[wake] voice replies of ${id} could not be turned off`, err);
  }
  if (going.get(id) !== mine) return true;
  going.delete(id);
  if (ok) forgive(id);
  return ok;
}

/** Switches a speaker off. `wanted`: the ear, perhaps of another tab, wants it on by now. */
export async function off(id: string, soft: boolean, wanted: (id: string) => boolean): Promise<void> {
  if ((await ask(id, soft)) || wanted(id)) return;
  const before = owed().find((e) => e.id === id);
  keep([...owed().filter((e) => e.id !== id), { id, soft: soft && before?.soft !== false }]);
  again(0, wanted);
}

/** Tries what is owed once. Not during a Conversation, which may be using that speaker. */
export async function pay(wanted: (id: string) => boolean): Promise<void> {
  await Promise.all(owed().map(async ({ id }) => {
    await inTurn(async () => undefined); // what he pressed before it counts
    const e = owed().find((o) => o.id === id);
    if (!e || going.has(id) || isConversationOn()) return;
    if (wanted(id)) forgive(id);
    else await ask(id, e.soft);
  }));
}
function again(step: number, wanted: (id: string) => boolean): void {
  cancel?.();
  cancel = null;
  const ms = AGAIN_MS[step];
  if (ms === undefined) return; // the next page, or his next move, tries again
  cancel = later(() => {
    cancel = null;
    void pay(wanted).then(() => { if (!cancel && owed().length) again(step + 1, wanted); });
  }, ms);
}

/** Test hook. */
export function resetOwed(fake: Later = LATER): void { cancel?.(); cancel = null; going.clear(); memory = "[]"; later = fake; }
