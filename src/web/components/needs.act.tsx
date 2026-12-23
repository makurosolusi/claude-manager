import { useState, type ReactNode } from "react";
import type { NeedItem } from "../../needs/needs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { answerAll } from "@/components/policy.request.group.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { plural } from "@/lib/format.ts";
import { jobAction } from "@/lib/jobs.client.ts";
import { answerApproval, ManagersApiError, recover, whyOf } from "@/lib/managers.client.ts";
import { forgetLater, rememberLater } from "@/lib/needs.later.ts";
import { answerQuestions, closeFinished, putOff, refreshNeeds, undoAnswers, undoFinished, UNDO_ANSWER_MS, type OwnerAnswer } from "@/lib/needs.store.ts";
import type { NeedAct } from "@/lib/overview.suggest.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

/** What a done action says, and how it is taken back. */
interface Done { text: string; undo?: () => Promise<unknown>; undoMs?: number }

export const closedText = (n: number): string => `Closed ${plural(n, "finished request")}`;

/** Answers equal approvals one by one, never with "always"; one that somebody answered first is left as it is. */
async function approve(ids: readonly string[], body: Parameters<typeof answerApproval>[1]): Promise<void> {
  try {
    for (const id of ids) {
      try { await answerApproval(id, body); }
      catch (e) { if (!(e instanceof ManagersApiError && e.status === 409)) throw e; }
    }
  } finally {
    refreshInbox();
    void refreshNeeds();
  }
}

async function answer(answers: readonly OwnerAnswer[]): Promise<Done> {
  const { items } = await answerQuestions(answers);
  return { text: items.length === 1 ? `Answered: ${items[0]!.answer}` : `Sent ${plural(items.length, "answer")}`, undo: () => undoAnswers(items.map((q) => q.id)), undoMs: UNDO_ANSWER_MS };
}

/** Does what a button says, through the routes that existed for it. */
export async function runNeedAct(act: NeedAct, item: NeedItem, requests: readonly RequestView[]): Promise<Done> {
  switch (act.kind) {
    case "answer": return answer([{ id: act.id, answer: act.answer }]);
    case "approve":
      await approve(act.ids, { decision: act.allow ? "allow" : "deny", ...(act.message ? { message: act.message } : {}) });
      return { text: act.allow ? "Allowed" : "Denied" };
    case "policy":
      await answerAll(requests.filter((r) => act.ids.includes(r.id)), act.allow ? "approve" : "deny").finally(() => { refreshInbox(); void refreshNeeds(); });
      return { text: act.allow ? "Approved" : "Denied" };
    case "run":
      await jobAction("run", act.job);
      // The failure he acted on leaves the list now; the new run brings its own if it fails too.
      await putOff(item.keys, "dismiss").catch((e: unknown) => console.warn(`needs: ${item.key} runs again but stays listed until the host's next look: ${whyOf(e)}`));
      return { text: "Started a new run" };
    case "resume":
      await recover(act.chat, "resume");
      void refreshNeeds();
      return { text: "Resumed" };
    case "close": {
      const { batch } = await closeFinished(act.ids);
      return { text: closedText(act.ids.length), undo: () => undoFinished(batch) };
    }
  }
}

const WHAT: Record<NeedAct["kind"], string> = { answer: "send the answer", approve: "answer the approval", policy: "answer the request", run: "start the job", resume: "resume the chat", close: "close the requests" };
const BACK = new Intl.DateTimeFormat("en", { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
/** "Wed 19:00": when something put off returns. */
export const backAt = (until: number): string => BACK.format(until);

export interface NeedsActions {
  /** Keys whose action runs now. */
  busy: ReadonlySet<string>;
  act: (item: NeedItem, act: NeedAct, requests?: readonly RequestView[]) => void;
  answerAll: (answers: readonly OwnerAnswer[]) => void;
  later: (item: NeedItem, until: "tonight" | "tomorrow" | "dismiss") => void;
  /** Brings back what was put off. */
  back: (keys: readonly string[]) => void;
  undoClosed: (batch: string) => void;
  /** What the last actions did, with Undo, one line each; render it above the list, where it outlives the row and covers nothing. */
  said: ReactNode[];
}

interface Said extends Done { id: number; failed?: boolean }

/** One line, "Answered: Yes · Undo"; its own component, so its timer keeps running while others come and go. */
function SaidLine({ said, onGone, onFail }: { said: Said; onGone: (id: number) => void; onFail: (text: string) => void }) {
  const [close] = useState(() => () => onGone(said.id));
  const { undo } = said;
  const takeBack = () => { close(); void undo!().catch((e: unknown) => onFail(couldnt("undo it", whyOf(e)))); };
  return (
    <NoticeBar tone={said.failed ? "danger" : "success"} onClose={close} autoDismissMs={said.undoMs}>
      <span className="[overflow-wrap:anywhere]">{said.text}</span>
      {undo && <> · <button type="button" onClick={takeBack} className="rounded-sm font-medium underline underline-offset-2 focus-ring max-sm:-my-3 max-sm:min-h-11 max-sm:min-w-11">Undo</button></>}
    </NoticeBar>
  );
}

let ids = 0;

/** The writes of the "Needs you" list. Each answers or puts off through the host, then the one list is read again. */
export function useNeedsActions(): NeedsActions {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState<readonly Said[]>([]);
  const say = (d: Omit<Said, "id">) => setSaid((s) => [...s, { ...d, id: ++ids }]);
  const gone = (id: number) => setSaid((s) => s.filter((x) => x.id !== id));
  const fail = (text: string) => say({ text, failed: true });
  const go = async (keys: readonly string[], what: string, fn: () => Promise<Done | null>) => {
    setBusy((b) => new Set([...b, ...keys]));
    try {
      const done = await fn();
      if (done) say(done);
    } catch (e) {
      fail(couldnt(what, whyOf(e)));
    } finally {
      setBusy((b) => new Set([...b].filter((k) => !keys.includes(k))));
    }
  };
  const back = (keys: readonly string[]) => void go(keys, "bring it back", async () => { await putOff(keys, null); forgetLater(keys, Date.now()); return null; });
  return {
    busy, back,
    act: (item, act, requests = []) => void go(item.keys, WHAT[act.kind], () => runNeedAct(act, item, requests)),
    answerAll: (answers) => void go(answers.map((a) => `question:${a.id}`), "send the answers", () => answer(answers)),
    later: (item, until) => void go(item.keys, until === "dismiss" ? "dismiss it" : "put it off", async () => {
      const r = await putOff(item.keys, until);
      const undo = () => putOff(item.keys, null).then(() => forgetLater(item.keys, Date.now()));
      if (until === "dismiss" || r.until === null) return { text: "Dismissed", undo };
      rememberLater(item, r.until, Date.now());
      return { text: `Back ${backAt(r.until)}`, undo };
    }),
    undoClosed: (batch) => void go([batch], "undo it", async () => { await undoFinished(batch); return null; }),
    said: said.map((s) => <SaidLine key={s.id} said={s} onGone={gone} onFail={fail} />),
  };
}
