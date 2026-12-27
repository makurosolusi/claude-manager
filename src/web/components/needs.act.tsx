import { useState, type ReactNode } from "react";
import type { NeedItem } from "../../needs/needs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { voidedText } from "@/components/approval.parts.tsx";
import { answerAll } from "@/components/policy.request.group.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import { sayOf } from "@/lib/host.say.ts";
import { jobAction } from "@/lib/jobs.client.ts";
import { answerApproval, ManagersApiError, recover, whyOf } from "@/lib/managers.client.ts";
import { answerQuestions, closeFinished, getNeeds, putOff, refreshNeeds, undoAnswers, undoFinished, UNDO_ANSWER_MS, type OwnerAnswer } from "@/lib/needs.store.ts";
import type { NeedAct } from "@/lib/overview.suggest.ts";
import { readStepLists } from "@/lib/requests.act.ts";
import { backTo, sendBack, setStatus } from "@/lib/tasks.client.ts";
import { shareTool, type ShareFailure } from "@/lib/tools.share.act.ts";
import { SHARE_SAY } from "@/lib/tools.share.words.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { clockAt, COULDNT } from "@/lib/workspace.dock.read.ts";
import { currentLang, words } from "../../lang/lang.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";

const SAY = words(
  {
    closedOne: (title: string) => `Closed “${title}”`, closedMany: (n: number) => `Closed ${plural(n, "finished request")}`, closedList: "Closed requests",
    answered: (answer: string) => `Answered: ${answer}`, sent: (n: number) => `Sent ${plural(n, "answer")}`, allowed: "Allowed", denied: "Denied", approved: "Approved",
    ran: "Started a new run", resumed: "Resumed", accepted: (title: string) => `Accepted “${title}”`, sentBack: (title: string) => `Marked “${title}” not right yet`,
    did: (title: string) => `Marked “${title}” done`, notYet: (title: string) => `The team has “${title}” again`,
    what: { answer: "send the answer", approve: "answer the approval", policy: "answer the request", run: "start the job", resume: "resume the chat", close: "close the requests", accept: "accept it", back: "mark it not right yet", did: "mark it done", notyet: "send it back to the team", share: "save your answer" },
    today: (at: string) => `today at ${at}`, tomorrow: (at: string) => `tomorrow at ${at}`, onDay: (day: string, at: string) => `${day} at ${at}`,
    dismissed: "Dismissed", putOff: (title: string, at: string) => `${title}: back ${at}`,
    undo: "Undo", undoIt: "undo it", bringBack: "bring it back", sendAnswers: "send the answers", dismissIt: "dismiss it", putItOff: "put it off",
  },
  {
    closedOne: (title) => `“${title}” ditutup`, closedMany: (n) => `${fmtInt(n)} permintaan yang selesai ditutup`, closedList: "Permintaan yang ditutup",
    answered: (answer) => `Dijawab: ${answer}`, sent: (n) => `${fmtInt(n)} jawaban terkirim`, allowed: "Diizinkan", denied: "Ditolak", approved: "Disetujui",
    ran: "Dijalankan lagi", resumed: "Dilanjutkan", accepted: (title) => `“${title}” diterima`, sentBack: (title) => `“${title}” ditandai belum beres`,
    did: (title) => `“${title}” ditandai sudah beres`, notYet: (title) => `Tim mengerjakan “${title}” lagi`,
    what: { answer: "mengirim jawaban", approve: "menjawab permintaan izin", policy: "menjawab permintaan", run: "menjalankan pekerjaan terjadwal", resume: "melanjutkan chat", close: "menutup permintaan", accept: "menerimanya", back: "menandai belum beres", did: "menandai sudah beres", notyet: "mengirim kembali ke tim", share: "menyimpan jawaban Anda" },
    today: (at) => `hari ini pukul ${at}`, tomorrow: (at) => `besok pukul ${at}`, onDay: (day, at) => `${day} pukul ${at}`,
    dismissed: "Diabaikan", putOff: (title, at) => `${title}: kembali ${at}`,
    undo: "Batalkan", undoIt: "membatalkannya", bringBack: "memunculkannya lagi", sendAnswers: "mengirim jawaban", dismissIt: "mengabaikannya", putItOff: "menundanya",
  },
);

/** What a done action says, and how it is taken back. */
interface Done { text: string; undo?: () => Promise<unknown>; undoMs?: number; /** The requests it closed. */ closed?: string[] }

const closedText = (titles: readonly string[]): string => (titles.length === 1 ? SAY().closedOne(titles[0]!) : SAY().closedMany(titles.length));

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
      {open && <ul aria-label={SAY().closedList}className="flex list-disc flex-col gap-0.5 pl-4">{titles.map((t, i) => <li key={i} className="[overflow-wrap:anywhere]">{t}</li>)}</ul>}
    </div>
  );
}

/** Answers equal approvals one by one, never with "always"; one that somebody answered first is left as it is. Returns why a yes became a no. */
async function approve(ids: readonly string[], body: Parameters<typeof answerApproval>[1]): Promise<string | null> {
  let voided: string | null = null;
  try {
    for (const id of ids) {
      try { voided = voidedText(await answerApproval(id, body)) ?? voided; }
      catch (e) { if (!(e instanceof ManagersApiError && e.status === 409)) throw e; }
    }
  } finally {
    refreshInbox();
    void refreshNeeds();
  }
  return voided;
}

async function answer(answers: readonly OwnerAnswer[]): Promise<Done> {
  const { items } = await answerQuestions(answers);
  return { text: items.length === 1 ? SAY().answered(items[0]!.answer!) : SAY().sent(items.length), undo: () => undoAnswers(items.map((q) => q.id)), undoMs: UNDO_ANSWER_MS };
}

class ShareFailed extends Error {
  constructor(readonly failure: ShareFailure) {
    super(failure.text);
  }
}

/** His answer about sharing a tool; the list is read again either way. A yes can be taken back. */
async function share(act: Extract<NeedAct, { kind: "share" }>): Promise<Done> {
  const { kind: _kind, ...asked } = act;
  const failure = await shareTool(asked);
  await refreshNeeds();
  if (failure) throw new ShareFailed(failure);
  if (act.action !== "approve") return { text: SHARE_SAY().refused(act.id) };
  const { id, version, sha256 } = act;
  const undo = async () => {
    // A no for this very content, not `withdraw`: that would also stop an older version he shared before.
    const failed = await shareTool({ action: "refuse", id, version, sha256 });
    void refreshNeeds();
    if (failed) throw new ShareFailed(failed);
  };
  return { text: SHARE_SAY().approved(act.id), undo };
}

/** Does what a button says, through the routes that existed for it. */
export async function runNeedAct(act: NeedAct, item: NeedItem, requests: readonly RequestView[]): Promise<Done> {
  switch (act.kind) {
    case "answer": return answer([{ id: act.id, answer: act.answer }]);
    case "approve": {
      const voided = await approve(act.ids, { decision: act.allow ? "allow" : "deny", ...(act.message ? { message: act.message } : {}) });
      return { text: voided ?? (act.allow ? SAY().allowed : SAY().denied) };
    }
    case "policy":
      await answerAll(requests.filter((r) => act.ids.includes(r.id)), act.allow ? "approve" : "deny").finally(() => { refreshInbox(); void refreshNeeds(); });
      return { text: act.allow ? SAY().approved : SAY().denied };
    case "run":
      await jobAction("run", act.job);
      // The failure he acted on leaves the list now; the new run brings its own if it fails too.
      await putOff(item.keys, "dismiss").catch((e: unknown) => console.warn(`needs: ${item.key} runs again but stays listed until the host's next look: ${whyOf(e)}`));
      return { text: SAY().ran };
    case "share": return share(act);
    case "resume":
      await recover(act.chat, "resume");
      void refreshNeeds();
      return { text: SAY().resumed };
    case "close": {
      const { batch, tasks } = await closeFinished(act.ids);
      const closed = tasks.map((t) => t.title);
      return { text: closedText(closed), closed, undo: () => undoFinished(batch) };
    }
    case "accept":
      await setStatus(act.task, "done", "review");
      return { text: SAY().accepted(sayOf(item).title), undo: () => setStatus(act.task, "review", "done", true) };
    case "back":
      await sendBack(act.task, act.note);
      return { text: SAY().sentBack(sayOf(item).title), undo: () => setStatus(act.task, "review", "in_progress", true) };
    case "did":
      await setStatus(act.task, "done", act.from);
      void readStepLists();
      return { text: SAY().did(sayOf(item).title), undo: () => setStatus(act.task, act.from, "done", true).finally(() => void readStepLists()) };
    case "notyet":
      await sendBack(act.task, act.note, act.from).finally(() => void readStepLists());
      return { text: SAY().notYet(sayOf(item).title), undo: () => setStatus(act.task, act.from, backTo(act.from), true).finally(() => void readStepLists()) };
  }
}

const BACK_DAY = { en: new Intl.DateTimeFormat("en", { weekday: "short" }), id: new Intl.DateTimeFormat("id-ID", { weekday: "short" }) };
/** "today at 19:00", "tomorrow at 09:00", "Wed at 09:00": when something put off returns. */
export function backAt(until: number, now = Date.now()): string {
  const [at, today] = [new Date(until), new Date(now)];
  const isDay = (add: number) => at.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() + add).toDateString();
  const [t, time] = [SAY(), clockAt(until)];
  return isDay(0) ? t.today(time) : isDay(1) ? t.tomorrow(time) : t.onDay(BACK_DAY[currentLang()].format(at), time);
}

/** Puts `item` off (Later, or a swipe that takes its row away): which one it was, and when it is back. */
export async function laterDone(item: NeedItem, until: "tonight" | "tomorrow" | "dismiss"): Promise<Done> {
  const r = await putOff(item.keys, until);
  return { text: until === "dismiss" || r.until === null ? SAY().dismissed : SAY().putOff(sayOf(item).title, backAt(r.until)), undo: () => putOff(item.keys, null) };
}

export interface NeedsActions {
  /** Keys whose action runs now. */
  busy: ReadonlySet<string>;
  act: (item: NeedItem, act: NeedAct, requests?: readonly RequestView[]) => void;
  answerAll: (answers: readonly OwnerAnswer[]) => void;
  later: (item: NeedItem, until: "tonight" | "tomorrow" | "dismiss") => void;
  /** Brings back what was put off. */
  back: (keys: readonly string[]) => void;
  /** By tool id: why his answer about sharing was not saved, for that card. */
  failed?: ReadonlyMap<string, ShareFailure>;
  undoClosed: (batch: string) => void;
  /** What the last actions did, with Undo, one line each; render it above the list, where it outlives the row and covers nothing. */
  said: ReactNode[];
}

interface Said extends Done { id: number; failed?: boolean }

/** One line, "Answered: Yes · Undo"; its own component, so its timer keeps running while others come and go. */
function SaidLine({ said, onGone, onFail, onUndone }: { said: Said; onGone: (id: number) => void; onFail: (text: string) => void; onUndone?: () => void }) {
  const [close] = useState(() => () => onGone(said.id));
  const { undo } = said;
  const takeBack = () => { close(); void undo!().then(onUndone, (e: unknown) => onFail(COULDNT()(SAY().undoIt, whyOf(e)))); };
  const button = undo && <button type="button" onClick={takeBack} className="rounded-sm font-medium underline underline-offset-2 focus-ring max-sm:-my-3 max-sm:min-h-11 max-sm:min-w-11">{SAY().undo}</button>;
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
  const [failed, setFailed] = useState<ReadonlyMap<string, ShareFailure>>(new Map());
  const forget = (id: string) => setFailed((m) => new Map([...m].filter(([k]) => k !== id)));
  /** On the tool's card; in a line above the list when no card of it is left. */
  const notShared = (failure: ShareFailure) => {
    if (getNeeds().view?.items.some((i) => i.tool?.id === failure.act.id)) setFailed((m) => new Map(m).set(failure.act.id, failure));
    else fail(failure.text);
  };
  const go = async (keys: readonly string[], what: string, fn: () => Promise<Done | null>) => {
    setBusy((b) => new Set([...b, ...keys]));
    try {
      const done = await fn();
      if (done) say(done);
    } catch (e) {
      if (e instanceof ShareFailed) notShared(e.failure);
      else fail(COULDNT()(what, whyOf(e)));
    } finally {
      setBusy((b) => new Set([...b].filter((k) => !keys.includes(k))));
      onDone?.();
    }
  };
  const back = (keys: readonly string[]) => void go(keys, SAY().bringBack, async () => { await putOff(keys, null); return null; });
  return {
    busy, back, failed,
    act: (item, act, requests = []) => {
      if (act.kind === "share") forget(act.id);
      void go(item.keys, SAY().what[act.kind], () => runNeedAct(act, item, requests));
    },
    answerAll: (answers) => void go(answers.map((a) => `question:${a.id}`), SAY().sendAnswers, () => answer(answers)),
    later: (item, until) => void go(item.keys, until === "dismiss" ? SAY().dismissIt : SAY().putItOff, () => laterDone(item, until)),
    undoClosed: (batch) => void go([batch], SAY().undoIt, async () => { await undoFinished(batch); return null; }),
    said: said.map((s) => <SaidLine key={s.id} said={s} onGone={gone} onFail={fail} onUndone={onDone} />),
  };
}
