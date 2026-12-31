import { ANSWER_MS, MORE_RETRY_MS, MORE_TRIES, REPORT_RETRIES } from "@/lib/conversation.quick.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { getQuickRow, postQuick, setQuickRow, stashNote, withNote, type QuickRowState } from "@/lib/quick.client.ts";
import { loadPast, orderShown } from "@/lib/quick.past.ts";
import { stepSay, whySay } from "@/lib/quick.say.ts";
import { setScreenMode } from "./screen.mode.ts";
import type { QuickCall, QuickOut } from "../../voice/quick.types.ts";

// A typed message that the quick agent is asked about first (docs/plans/on-screen-mode-t2674.md, D2). Loaded when first needed.
// Each message ends in exactly one of two ways: the order did it, or it is sent once as it is.

/** How often the dashboard is asked to get ready for a chat, at most. */
const WARM_MS = 60_000;
/** How often, and how many times more, the chat is asked for an ended order that it does not hold yet. */
const SHOWN_AGAIN_MS = 5_000;
const SHOWN_TRIES = 24;

const DEPS = {
  call: postQuick,
  orderShown,
  loadPast,
  wait: (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); }),
};
export type TypedDeps = typeof DEPS;

/** One per open page; turns are counted under it. */
const page = crypto.randomUUID();
let turn = 0;
/** This page may not ask (not the computer that runs claude-manager), until it is loaded anew. */
let refused = false;
const warmed = new Map<string, number>();

const isRefusal = (err: unknown): boolean => err instanceof ManagersApiError && err.status === 403 && err.code === "local-only";

async function ask(deps: TypedDeps, c: Omit<QuickCall, "page">): Promise<QuickOut> {
  try {
    return await deps.call({ ...c, page });
  } catch (err) {
    if (isRefusal(err)) refused = true;
    throw err;
  }
}

export function warm(managerId: string, deps: TypedDeps = DEPS, now = Date.now()): void {
  if (refused || now - (warmed.get(managerId) ?? -WARM_MS) < WARM_MS) return;
  warmed.set(managerId, now);
  // Without it the first order starts the session itself.
  void ask(deps, { do: "start", managerId, turn, typed: true }).catch((err: unknown) => console.warn(`screen: getting ready for ${managerId} failed`, err));
}

/** The mode on or off by hand. An answer that never came reads as a pass, and the mode stays as it was. */
export async function turnScreen(managerId: string, on: boolean, deps: TypedDeps = DEPS): Promise<QuickOut> {
  try {
    const out = await ask(deps, { do: on ? "on" : "off", managerId, turn });
    setScreenMode(managerId, out.mode);
    return out;
  } catch (err) {
    console.warn(`screen: turning the mode ${on ? "on" : "off"} for ${managerId} failed`, err);
    return { kind: "pass", late: true, mac: "" };
  }
}

export interface TypedOrder {
  managerId: string;
  text: string;
  /** Takes his held bubble away. */
  off(): void;
  /** Marks the bubble as done on screen. */
  took?(): void;
  /** The ordinary send. */
  send(): Promise<boolean>;
}

/** Resolves true once an order took the words, else what the ordinary send resolves to. Never rejects. */
export async function runTyped(order: TypedOrder, deps: TypedDeps = DEPS): Promise<boolean> {
  const { managerId, text } = order;
  if (refused) return pass(order);
  const n = ++turn;
  const before = getQuickRow();
  // The last typed order's row, over and with its words in the chat, makes room as a spoken one does on the next sentence.
  if (before?.typed && before.inTurn && before.end) setQuickRow(null);
  const gone = Symbol("no answer");
  let out: QuickOut | typeof gone = gone;
  try {
    out = await Promise.race([ask(deps, { do: "go", managerId, turn: n, text, typed: true }), deps.wait(ANSWER_MS).then(() => gone)]);
  } catch (err) {
    console.warn(`screen: turn ${n} of ${managerId} was not judged`, err);
  }
  if (out === gone) {
    // What may have begun under this turn is cancelled, so the order can't run beside the message.
    if (!refused) void tell(deps, "leave", managerId, n);
    return pass(order);
  }
  setScreenMode(managerId, out.mode);
  if (out.kind !== "steps") return pass(order, out.note && { note: out.note, turn: n });
  order.took?.();
  void follow(order, n, out, deps);
  return true;
}

/** The ordinary send, once, with the note that goes along. */
async function pass({ managerId, text, off, send }: TypedOrder, noted?: { note: string; turn: number } | ""): Promise<boolean> {
  if (noted) stashNote(managerId, text, noted.note, `${page}:${noted.turn}`, true);
  try {
    off();
    const ok = await send();
    // A note the send never picked up must not join later words.
    if (!ok && noted) withNote(managerId, text, undefined);
    return ok;
  } catch (err) {
    console.warn(`screen: sending to ${managerId} failed`, err);
    if (noted) withNote(managerId, text, undefined);
    return false;
  }
}

/** The newest typed order on the row. */
let shown = 0;

/** Shows the order until it is over, then settles his bubble. */
async function follow(order: TypedOrder, n: number, first: QuickOut, deps: TypedDeps): Promise<void> {
  const { managerId, text } = order;
  shown = Math.max(shown, n);
  let row: QuickRowState | null = null;
  /** How the order stands by its answers, whatever he asked for meanwhile. */
  let real: QuickRowState["end"] = null;
  const show = (next: QuickRowState): void => {
    row = next;
    if (n === shown) setQuickRow(next);
  };
  const stop = (): void => {
    if (!row || row.end) return;
    show({ ...row, end: { how: "stopped" } });
    void ask(deps, { do: "stop", managerId, turn: n }).catch((err: unknown) => {
      console.warn(`screen: stopping turn ${n} of ${managerId} failed`, err);
      if (row?.end?.how === "stopped") show({ ...row, end: real });
    });
  };
  const progress = (out: QuickOut): void => {
    real = out.more ? null : out.kind === "steps" && !out.note ? { how: "done" } : { how: "not-done", why: whySay(out.why, out.who, out.about) };
    const did = out.did ?? [], unsure = out.unsure ?? [];
    show({
      managerId, turn: n, page, typed: true, ...(!out.more && out.note && { inTurn: true as const }), heard: text, mac: out.mac || row?.mac || "",
      end: row?.end?.how === "stopped" ? row.end : real, stop,
      step: out.more && out.line ? stepSay(out.line, [...did, ...unsure]) : null,
      did: out.did?.map((line, i) => stepSay(line, did.slice(0, i))) ?? row?.did ?? [],
      unsure: out.kind === "steps" ? unsure.map((line, i) => stepSay(line, [...did, ...unsure.slice(0, i)])) : row?.unsure ?? [],
      ...(out.said && { said: out.said }),
    });
  };

  let out = first;
  let fails = 0;
  try {
    progress(out);
    while (out.more) {
      try {
        out = await ask(deps, { do: "more", managerId, turn: n });
        fails = 0;
      } catch (err) {
        if (++fails < MORE_TRIES) { await deps.wait(MORE_RETRY_MS); continue; }
        console.warn(`screen: the steps of turn ${n} of ${managerId} could not be followed`, err);
        // The order has his words; whether it finished is not known.
        const last = row as QuickRowState | null;
        if (last) show({ ...last, step: null, end: { how: "lost" } });
        break;
      }
      setScreenMode(managerId, out.mode);
      progress(out);
    }
    if (!out.more && out.note) {
      const ok = await pass(order, { note: out.note, turn: n });
      await report(deps, managerId, n, ok ? "told" : "untold");
      return;
    }
  } catch (err) {
    console.warn(`screen: following turn ${n} of ${managerId} failed`, err);
  }
  // Without the order in the chat the bubble is the only place his words stand, so it stays.
  if (await inChat(deps, managerId, `${page}:${n}`)) order.off();
}

/** Whether the order came to stand in the chat, asked for a while: the dashboard may be starting again. */
async function inChat(deps: TypedDeps, managerId: string, key: string): Promise<boolean> {
  for (let again = 0; ; again++) {
    try {
      if (await deps.orderShown(managerId, key)) return true;
    } catch (err) {
      console.warn(`screen: order ${key} of ${managerId} could not be looked up`, err);
    }
    if (again === SHOWN_TRIES) return false;
    await deps.wait(SHOWN_AGAIN_MS);
  }
}

/** Whether the order's note went out with his words; without either the dashboard tells the manager itself. */
async function report(deps: TypedDeps, managerId: string, n: number, what: "told" | "untold"): Promise<void> {
  if (await tell(deps, what, managerId, n)) await deps.loadPast(managerId);
}

/** A word the dashboard must get, tried again when it is lost; false when it never arrived. */
async function tell(deps: TypedDeps, what: "told" | "untold" | "leave", managerId: string, n: number): Promise<boolean> {
  for (let again = 0; ; again++) {
    try {
      await ask(deps, { do: what, managerId, turn: n });
      return true;
    } catch (err) {
      if (again === REPORT_RETRIES) {
        console.warn(`screen: ${what} for turn ${n} of ${managerId} did not arrive`, err);
        return false;
      }
      await deps.wait(MORE_RETRY_MS);
    }
  }
}
