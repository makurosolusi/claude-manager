import { useState, type ReactNode } from "react";
import type { NeedItem } from "../../needs/needs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { answerAll } from "@/components/policy.request.group.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { plural } from "@/lib/format.ts";
import { jobAction } from "@/lib/jobs.client.ts";
import { answerApproval, ManagersApiError, recover, whyOf } from "@/lib/managers.client.ts";
import { answerQuestions, closeFinished, putOff, refreshNeeds, undoAnswers, undoFinished, UNDO_ANSWER_MS, type OwnerAnswer } from "@/lib/needs.store.ts";
import type { NeedAct } from "@/lib/overview.suggest.ts";
import { sendBack, setStatus } from "@/lib/tasks.client.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

/** What a done action says, and how it is taken back. */
interface Done { text: string; undo?: () => Promise<unknown>; undoMs?: number; /** The requests it closed. */ closed?: string[] }

const closedText = (titles: readonly string[]): string => (titles.length === 1 ? `Closed “${titles[0]}”` : `Closed ${plural(titles.length, "finished request")}`);

/** Which finished requests were closed: one by its title, cut to fit; more as a number that opens to their titles. `undo`: the button after it. */
export function ClosedLine({ titles, undo }: { titles: readonly string[]; undo?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const text = closedText(titles);
  return (
    <div className="min-w-0">
      <p className="flex min-w-0 items-baseline gap-1">
        {titles.length === 1 ? <span className="truncate" title={titles[0]}>{text}</span>
          : <button type="button" aria-expanded={open} title={titles.join("\n")} onClick={() => setOpen((o) => !o)} className="rounded-sm text-left hover:underline focus-ring max-sm:min-h-11">{text}</button>}
        {undo && <><span> · </span>{undo}</>}
      </p>
      {open && <ul aria-label="Closed requests" className="flex list-disc flex-col gap-0.5 pl-4">{titles.map((t, i) => <li key={i} className="[overflow-wrap:anywhere]">{t}</li>)}</ul>}
    </div>
  );
}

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
      const { batch, tasks } = await closeFinished(act.ids);
      const closed = tasks.map((t) => t.title);
      return { text: closedText(closed), closed, undo: () => undoFinished(batch) };
    }
    case "accept":
      await setStatus(act.task, "done", "review");
      return { text: `Accepted “${item.title}”`, undo: () => setStatus(act.task, "review", "done") };
    case "back":
      await sendBack(act.task, act.note);
      return { text: `Sent back “${item.title}”`, undo: () => setStatus(act.task, "review", "in_progress") };
  }
}

const WHAT: Record<NeedAct["kind"], string> = { answer: "send the answer", approve: "answer the approval", policy: "answer the request", run: "start the job", resume: "resume the chat", close: "close the requests", accept: "accept it", back: "send it back" };
const BACK_DAY = new Intl.DateTimeFormat("en", { weekday: "short" });
/** "today at 19:00", "tomorrow at 09:00", "Wed at 09:00": when something put off returns. */
export function backAt(until: number, now = Date.now()): string {
  const [at, today] = [new Date(until), new Date(now)];
  const isDay = (add: number) => at.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() + add).toDateString();
  return `${isDay(0) ? "today" : isDay(1) ? "tomorrow" : BACK_DAY.format(at)} at ${clockAt(until)}`;
}

/** Puts `item` off (Later, or a swipe that takes its row away): which one it was, and when it is back. */
export async function laterDone(item: NeedItem, until: "tonight" | "tomorrow" | "dismiss"): Promise<Done> {
  const r = await putOff(item.keys, until);
  return { text: until === "dismiss" || r.until === null ? "Dismissed" : `${item.title}: back ${backAt(r.until)}`, undo: () => putOff(item.keys, null) };
}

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
function SaidLine({ said, onGone, onFail, onUndone }: { said: Said; onGone: (id: number) => void; onFail: (text: string) => void; onUndone?: () => void }) {
  const [close] = useState(() => () => onGone(said.id));
  const { undo } = said;
  const takeBack = () => { close(); void undo!().then(onUndone, (e: unknown) => onFail(couldnt("undo it", whyOf(e)))); };
  const button = undo && <button type="button" onClick={takeBack} className="rounded-sm font-medium underline underline-offset-2 focus-ring max-sm:-my-3 max-sm:min-h-11 max-sm:min-w-11">Undo</button>;
  return (
    <NoticeBar tone={said.failed ? "danger" : "success"} onClose={close} autoDismissMs={said.undoMs}>
      {said.closed ? <ClosedLine titles={said.closed} undo={button} /> : <><span className="[overflow-wrap:anywhere]">{said.text}</span>{button && <> · {button}</>}</>}
    </NoticeBar>
  );
}

let ids = 0;

/** The writes of the "Needs you" list. Each answers or puts off through the host, then the one list is read again. `onDone`: after each, for a page that shows the same tasks. */
export function useNeedsActions(onDone?: () => void): NeedsActions {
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
      onDone?.();
    }
  };
  const back = (keys: readonly string[]) => void go(keys, "bring it back", async () => { await putOff(keys, null); return null; });
  return {
    busy, back,
    act: (item, act, requests = []) => void go(item.keys, WHAT[act.kind], () => runNeedAct(act, item, requests)),
    answerAll: (answers) => void go(answers.map((a) => `question:${a.id}`), "send the answers", () => answer(answers)),
    later: (item, until) => void go(item.keys, until === "dismiss" ? "dismiss it" : "put it off", () => laterDone(item, until)),
    undoClosed: (batch) => void go([batch], "undo it", async () => { await undoFinished(batch); return null; }),
    said: said.map((s) => <SaidLine key={s.id} said={s} onGone={gone} onFail={fail} onUndone={onDone} />),
  };
}
