import type { Database } from "bun:sqlite";
import { appendAlert } from "../alerts/alerts.queue.ts";
import { normalizeText } from "../brain/brain.score.ts";
import { CliError } from "../cli.error.ts";
import { stoppedExit } from "../host/drive.rules.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { ASK_REASONS, type NeedsVerbs, type OwnerQuestion } from "../needs/needs.types.ts";
import { PICK_TALL } from "../needs/pick.types.ts";
import { chatSafe, cleanLine } from "../nodes/nodes.text.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { picture, type Ready, storeFiles } from "../proofs/proofs.host.ts";
import { expandHome, readScreenshot } from "../telegram/telegram.photo.file.ts";
import { answersOnly, ASKS_MAX, exactQuestion, isBare, isStoredReport, plainText, QUESTION_MAX, RECOMMEND_MAX, rewords, sameQuestion, typedAnswer } from "./questions.detect.ts";
import {
  addQuestion, answeredBy, answerQuestion, claimDelivery, closedSince, closeQuestion, everyOpenQuestion, getQuestion, markDelivered, openQuestions, orphanQuestions, passQuestions, reopenQuestion, reportBrokenRows, undelivered,
} from "./questions.store.ts";
import { canonKey } from "./tasks.samefolder.ts";
import { getTask } from "./tasks.store.ts";
import { OPEN_STATUSES, taskRef, type InboxChannel } from "./tasks.types.ts";

// Questions to the owner in the host (docs/plans/improve-backbone.md §2): a manager files one, or the host finds it in a reply; he answers
// it once from any channel, and the answer goes to the manager as an app turn. An answer settles its question only: it never passes
// through the `send` verb, so no order or permission is ever read from it.

/** Undo time of an answer given with a button. */
export const UNDO_MS = 5000;
/** The timer fires a little after UNDO_MS, so the clock agrees that it is over. */
const TIMER_SLACK_MS = 50;
const OPEN_MAX = 10;
const OPTIONS_MAX = 4;
const PICTURES_MIN = 2;
const OPTION_MAX = 60;
const PLACE_MAX = 300;
/** No white space, control or invisible character, bracket, quote or backslash. */
const PLACE_RE = /^#\/[^\s\p{Cc}\p{Cf}<>"'`\\]*$/u;
const ANSWER_MAX = 1000;
const WHY_MAX = 200;
/** A question found in a reply is not shown again this long after the same one was settled. */
const SETTLED_MS = 24 * 3_600_000;
/** How long a filed question may be what a reply repeats: one of an earlier turn says nothing about this reply. */
const JUST_FILED_MS = 30 * 60_000;
/** An answer that could not be sent for this long starts no turn any more: it waits as a note. */
const TURN_MAX_AGE_MS = 24 * 3_600_000;
/** Longest question text the turn to the manager quotes. */
const QUOTE_MAX = 120;
/** Message uuids remembered, so a resent message is not read twice. */
const SEEN_MAX = 500;
const UNAVAILABLE = 503;
const BY_RE = /^(?:owner:[^\s]{1,80}|telegram:-?\d{1,20})$/;
export const FILE_IT = "File questions with owner_question.";
/** The refusal of a question without a reason or an own attempt: it says what to do instead. */
const DECIDE_YOURSELF = `Not filed. Decide it yourself, tell him what you chose, and offer undo. Only if you truly can't, ask again with because (${ASK_REASONS.join(", ")}) and tried (one line: how you tried to settle it alone).`;

/** What the host's registry gives. */
export interface QuestionsHost {
  list(): (Pick<ManagerRecord, "id" | "projectKey" | "unattended" | "ownerStopHeld"> & Partial<Pick<ManagerRecord, "status" | "exit" | "cwd">>)[];
  inMessageTurn(id: string): boolean;
  /** Adds `note` to what the chat reads at the start of its next turn. Unlike a worker note it never starts one. */
  recordExit(id: string, patch: { exit: ManagerRecord["exit"]; note: string }): unknown;
  /** `same`: it carries his answer, so it goes on with his request (manager.registry.ts `send`). */
  send(id: string, text: string, uuid: string, from: "app", imageIds: readonly string[], by: string, o: { same: true }): Promise<void>;
}

type Chat = ReturnType<QuestionsHost["list"]>[number];

export interface QuestionsDeps {
  /** tasks.db; null when it could not be opened: every verb is 503. */
  db: Database | null;
  reg: QuestionsHost;
  /** The budget of the chat is paused: an answer waits as a note instead of waking it. */
  budgetPaused: (managerId: string) => boolean;
  /** Whether the message of this question reached the Telegram chat he writes in. Default: never. */
  shownOnTelegram?: (id: number) => boolean;
  /** The chat's running turn answers his question about an item (needs.ask.host.ts). */
  askTurn?: (managerId: string) => boolean;
  /** Gives open work of removed chats a living one (tasks.host.ts); false when that failed. */
  adopt?: () => boolean;
  log: (line: string) => void;
  /** A manager filed a new question (never one found in a reply: he got that reply). */
  onAsked?: (q: OwnerQuestion) => void;
  /** Questions of these chats were added, answered, reopened or closed. */
  onChanged?: (managerIds: string[]) => void;
  /** Test seams. */
  now?: () => number;
  later?: (fn: () => void, ms: number) => void;
}

/** His message, as `tasks.capture` gets it. */
export interface TypedArgs { managerId: string; uuid: string; text: string; channel: InboxChannel }

export interface Questions {
  handlers: HostHandlers;
  /** His own message in a chat: answers the one open question, or counts as passed over. Never throws. */
  typed(a: TypedArgs): OwnerQuestion | null;
  /** The `asks` of `board.close`: stores what is new and returns it. Never throws. */
  fileProse(managerId: string, asks: unknown): OwnerQuestion[];
  /** Closes what went away and sends the answers whose Undo is over; settles when those sends did. */
  tick(): Promise<void>;
}

type Verb = "questions.ask" | "questions.list" | "questions.close" | "questions.answer" | "questions.undo";
type Args<V extends Verb> = NeedsVerbs[V]["args"];
type Result<V extends Verb> = NeedsVerbs[V]["result"];
const conflict = (message: string) => new CliError(message, 1, "conflict");
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** One plain line: markdown, control and invisible characters off, then secrets (an invisible mark must not hide one). */
const dataLine = (v: string): string => redactSecrets(cleanLine(plainText(v), Infinity).replace(/\s+/g, " "));

/** `v` as stored text, or a 400 that names the field. */
function field(v: unknown, what: string, max: number): string {
  if (typeof v !== "string") throw new CliError(`${what} must be a string`);
  const s = dataLine(v);
  if (!s) throw new CliError(`${what} must not be empty`);
  if (s.length > max) throw new CliError(`${what} is longer than ${max} characters`);
  return s;
}

function optionsOf(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > OPTIONS_MAX) throw new CliError(`options must be a list of at most ${OPTIONS_MAX}`);
  const out = v.map((o) => field(o, "option", OPTION_MAX));
  if (new Set(out.map(normalizeText)).size !== out.length) throw new CliError("two options are the same");
  return out;
}

/** One picture path per option, or none at all. */
function picturesOf(v: unknown, options: readonly string[]): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length !== options.length || v.length < PICTURES_MIN) {
    throw new CliError(`pictures takes one picture path per option, in the same order, ${PICTURES_MIN} to ${OPTIONS_MAX} of them. Nothing was filed.`);
  }
  return v;
}

/** The dashboard page the question is about, or null: only ever an address inside this app, because his click follows it. */
function placeOf(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = typeof v === "string" ? v.trim() : null;
  if (s === "") return null;
  if (s === null || s.length > PLACE_MAX || !PLACE_RE.test(s)) {
    throw new CliError(`place must be a dashboard address that starts with #/ (like #/workspace?card=telegram), at most ${PLACE_MAX} characters, without spaces, quotes, < > or backslashes. Nothing was filed.`);
  }
  return s;
}

const byOf = (by: unknown): string => {
  if (typeof by !== "string" || !BY_RE.test(by)) throw new CliError('by must be "owner:<device id|loopback>" or "telegram:<id>": only the owner answers');
  return by;
};

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The turn that brings his answers to the manager. */
export function answerTurn(qs: readonly OwnerQuestion[]): string {
  const said = qs.map((q) => `Owner answered Q-${q.id} "${cut(q.text, QUOTE_MAX)}": ${q.answer}`);
  const what = qs.length === 1 ? "This settles that question only; it is" : "These settle those questions only; they are";
  return chatSafe(`${APP_MARK} ${said.map((s) => (/[.!?]$/.test(s) ? s : `${s}.`)).join("\n")} ${what} not a permission or an order to push, deploy or release.`);
}

export function startQuestions(d: QuestionsDeps): Questions {
  const { db } = d;
  if (!db) {
    const down = () => { throw new CliError("tasks unavailable: tasks.db could not be opened", UNAVAILABLE, "server"); };
    return {
      handlers: { "questions.ask": down, "questions.list": down, "questions.close": down, "questions.answer": down, "questions.undo": down },
      typed: () => null, fileProse: () => [], tick: async () => undefined,
    };
  }
  const now = d.now ?? Date.now;
  const later = d.later ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms).unref());
  const seen = new Set<string>();
  /** Chats with a send under way, so a slow one holds up no other and no answer is sent twice. */
  const sending = new Set<string>();
  /** The last failure logged per chat: a lasting one is one line, not one per tick. */
  const failed = new Map<string, string>();
  /** Answers he gave while the chat was stopped by him already: they may wake it. */
  const afterStop = new Set<number>();
  /** Filed questions a reply also asked, in other words: a typed "ya" may mean less than they ask, so the manager reads it. */
  const reworded = new Set<number>();
  reportBrokenRows(db, d.log);
  const closeRepeat = (prose: OwnerQuestion, filed: OwnerQuestion) => {
    closeQuestion(db, prose.id, "host", `the same as Q-${filed.id}`, now());
    reworded.add(filed.id);
  };

  const changed = (ids: readonly string[]) => { if (ids.length) d.onChanged?.([...new Set(ids)]); };
  /** For the calls inside the owner's message and the closing card, which must not fail over a question. */
  const guarded = <T>(what: string, fallback: T, fn: () => T): T => {
    try {
      return fn();
    } catch (err) {
      d.log(`questions: ${what} failed: ${msg(err)}`);
      return fallback;
    }
  };
  // An older detector may have filed a plain report as a question. Closed at start and nobody is told: no page is open yet.
  guarded("judging the stored questions from replies again", undefined, () => {
    const open = everyOpenQuestion(db);
    for (const q of open) {
      if (q.source !== "prose") continue;
      if (isStoredReport(q)) {
        closeQuestion(db, q.id, "host", "it was a report, not a question", now());
        continue;
      }
      // Pairs an older host stored: the reply repeating what was just filed.
      const filed = open.find((f) => f.source === "tool" && f.managerId === q.managerId && f.passed === 0 && f.id < q.id && q.askedAt - f.askedAt <= JUST_FILED_MS && rewords(q.text, f.text));
      if (filed) closeRepeat(q, filed);
    }
  });
  /** Closes the questions whose task is gone, or whose chat is and no other chat of the project can take them. */
  const sweep = () => {
    if (d.adopt?.() === false) return; // what could still move must not be closed; the next sweep tries again
    const gone = orphanQuestions(db, new Set(d.reg.list().map((m) => m.id)))
      .filter(({ q, why }) => closeQuestion(db, q.id, "host", why === "chat" ? "the chat was removed" : `${taskRef(q.taskId!)} is finished`, now()));
    for (const { q } of gone) reworded.delete(q.id);
    changed(gone.map(({ q }) => q.managerId));
  };
  const chatOf = (id: unknown) => {
    const m = d.reg.list().find((x) => x.id === id);
    if (!m) throw new CliError(`no manager ${String(id).slice(0, 60)}`, 1, "not_found");
    return m;
  };
  /** A session that answers another device, or runs without him, asks him nothing. */
  const silent = (m: { id: string; unattended?: boolean }) => m.unattended === true || d.reg.inMessageTurn(m.id);
  const questionOf = (id: unknown): OwnerQuestion => {
    const q = typeof id === "number" && Number.isInteger(id) ? getQuestion(db, id) : null;
    if (!q) throw new CliError(`no question Q-${String(id).slice(0, 20)}`, 1, "not_found");
    return q;
  };
  /** His Stop holds this chat: its session ended by it, or it is live and he cut its last turn. */
  const endedByHim = (m: Chat) => stoppedExit({ status: m.status ?? "waiting", exit: m.exit ?? null });
  const stoppedBy = (m: Chat) => m.ownerStopHeld === true || endedByHim(m);
  /**
   * Whether he stopped the chat after `q` was answered. A Stop of a chat that slept already, or of a turn, leaves no time of its own, so
   * without the knowledge that it was stopped before (a new host) it counts as later: a note waits, a turn costs.
   */
  const stoppedSince = (m: Chat, q: OwnerQuestion): boolean => stoppedBy(m) && (!afterStop.has(q.id) || (endedByHim(m) && Date.parse(m.exit!.at) >= q.closedAt!));
  const settled = (q: OwnerQuestion) => conflict(q.state === "answered" ? `Q-${q.id} is already answered` : `Q-${q.id} is closed: ${q.why}`);

  /** The given pictures, each read by the checked reader of proof pictures and re-encoded; any bad one refuses them all. */
  const readPictures = async (paths: readonly string[], options: readonly string[], cwd: string | undefined): Promise<Ready[]> => {
    const ready: Ready[] = [];
    // One at a time: decoding several large pictures at once costs memory for no gain he can see.
    for (const [i, path] of paths.entries()) {
      try {
        ready.push(await picture(readScreenshot(expandHome(path) ?? "", [], { projects: cwd ? [cwd] : [], log: d.log }), "Nothing was filed."));
      } catch (err) {
        throw new CliError(`Not filed: the picture for "${options[i]}" was refused (${msg(err)})`);
      }
    }
    return ready;
  };

  const ask = async (a: Args<"questions.ask">): Promise<Result<"questions.ask">> => {
    const m = chatOf(a?.managerId);
    if (silent(m)) throw conflict("no question can be filed in this turn: it is not the owner's");
    const text = field(a.question, "question", QUESTION_MAX);
    // A chat outlives an update of the host, with the tool it started with: one that sends neither field does not know them.
    const olderTool = a.because === undefined && a.tried === undefined;
    if (!olderTool && (!ASK_REASONS.includes(a.because) || typeof a.tried !== "string" || !dataLine(a.tried))) throw new CliError(DECIDE_YOURSELF);
    const recommend = a.recommend === undefined ? null : field(a.recommend, "recommend", RECOMMEND_MAX);
    const options = optionsOf(a.options);
    const paths = picturesOf(a.pictures, options);
    const place = placeOf(a.place);
    sweep();
    /** The question that is there already; throws when no new one may be filed. */
    const standing = (): OwnerQuestion | null => {
      const open = openQuestions(db, m.id);
      const same = open.find((q) => sameQuestion(text, q.text)) ?? undelivered(db).find((q) => q.managerId === m.id && exactQuestion(text, q.text));
      if (same) return same;
      if (a.taskId !== undefined) {
        const t = typeof a.taskId === "number" ? getTask(db, a.taskId) : null;
        if (!t || t.project !== canonKey(db, m.projectKey, m.cwd)) throw new CliError(`no task ${String(a.taskId).slice(0, 20)} in this project`, 1, "not_found");
        if (!OPEN_STATUSES.includes(t.status)) throw conflict(`${taskRef(t.id)} is ${t.status}; file the question without it`);
      }
      if (open.length >= OPEN_MAX) throw conflict(`${OPEN_MAX} questions are open in this chat; close the ones that are settled first`);
      return null;
    };
    const add = (pictures: string[]) => addQuestion(db, { managerId: m.id, project: canonKey(db, m.projectKey, m.cwd), taskId: a.taskId ?? null, text, recommend, options, pictures, place, source: "tool", askedAt: now() });
    let existing = standing();
    if (existing) return { question: existing, existing: true };
    let question: OwnerQuestion;
    if (!paths.length) question = add([]);
    else {
      const ready = await readPictures(paths, options, m.cwd);
      // Looked up again after the last await, so two asks at once file one and keep the limit.
      existing = standing();
      if (existing) return { question: existing, existing: true };
      // The name carries the shape to the card (phone screens get tall frames); a mixed set or an unknown size does not.
      const tall = ready.every((r) => r.width !== null && r.height !== null && r.height > r.width);
      try {
        question = storeFiles(tall ? PICK_TALL : "pick", ready, add);
      } catch (err) {
        throw new CliError(`Not filed: the pictures could not be saved (${msg(err)})`);
      }
    }
    // A reply may have asked it first, in other words: the filed one stands.
    guarded(`closing the repeats of Q-${question.id}`, undefined, () => {
      for (const q of openQuestions(db, m.id)) if (q.source === "prose" && q.passed === 0 && now() - q.askedAt <= JUST_FILED_MS && !isBare(q.text) && rewords(q.text, text)) closeRepeat(q, question);
    });
    d.onAsked?.(question);
    changed([m.id]);
    return { question, existing: false };
  };

  const close = (a: Args<"questions.close">): Result<"questions.close"> => {
    const q = questionOf(a?.id);
    if (q.managerId !== a.managerId) throw new CliError(`no question Q-${q.id} in this chat`, 1, "not_found");
    const why = field(a.why, "why", WHY_MAX);
    const question = closeQuestion(db, q.id, `manager:${q.managerId}`, `closed by the manager: ${why}`, now());
    if (!question) throw settled(q);
    reworded.delete(q.id);
    changed([q.managerId]);
    return { question };
  };

  /** Answers every question that is still open; 409 only when none was, so a list sent a moment late still counts. */
  const answer = (a: Args<"questions.answer">): Result<"questions.answer"> => {
    const by = byOf(a?.by);
    if (!Array.isArray(a.answers) || !a.answers.length) throw new CliError("answers must be a list");
    sweep();
    const given = a.answers.map((x) => ({ q: questionOf(x?.id), text: field(x?.answer, "answer", ANSWER_MAX) }));
    if (new Set(given.map((g) => g.q.id)).size !== given.length) throw new CliError("one answer per question");
    const items = db.transaction(() => given.flatMap((g) => answerQuestion(db, g.q.id, g.text, by, now()) ?? [])).immediate();
    if (!items.length) throw settled(given[0]!.q);
    const stopped = new Set(d.reg.list().filter(stoppedBy).map((m) => m.id));
    for (const q of items) {
      stopped.has(q.managerId) ? afterStop.add(q.id) : afterStop.delete(q.id);
      reworded.delete(q.id);
    }
    later(() => void tick(), UNDO_MS + TIMER_SLACK_MS);
    changed(items.map((q) => q.managerId));
    return { items };
  };

  const undo = (a: Args<"questions.undo">): Result<"questions.undo"> => {
    byOf(a?.by);
    if (!Array.isArray(a.ids) || !a.ids.length) throw new CliError("ids must be a list");
    const items = db.transaction(() => a.ids.map((id) => {
      const q = questionOf(id);
      const again = reopenQuestion(db, q.id, now());
      if (!again) throw conflict(q.state === "answered" ? `the manager has the answer to Q-${q.id} already` : `Q-${q.id} is ${q.state}`);
      return again;
    })).immediate();
    changed(items.map((q) => q.managerId));
    return { items };
  };

  const typed = (a: TypedArgs): OwnerQuestion | null => guarded(`his message in chat ${a.managerId}`, null, () => {
    if (a.channel === "backfill" || seen.has(a.uuid) || answeredBy(db, a.uuid)) return null;
    if (seen.size >= SEEN_MAX) seen.clear();
    seen.add(a.uuid);
    const open = openQuestions(db, a.managerId);
    if (!open.length) return null;
    const phone = a.channel === "telegram";
    const text = dataLine(a.text);
    // One Telegram chat holds the questions of every manager: a "ya" there can only mean one he got there, and only when it is alone.
    const could = phone ? everyOpenQuestion(db).filter((q) => d.shownOnTelegram?.(q.id)) : open;
    const one = could.length === 1 && could[0]!.managerId === a.managerId && could[0]!.passed === 0 ? could[0]! : null;
    const said = one && !reworded.has(one.id) ? typedAnswer(one, text) : null;
    const done = one && said ? answerQuestion(db, one.id, said, `owner:${a.channel}`, now(), a.uuid) : null;
    if (!done) {
      // An answer that may be meant for something else takes nothing away; the manager reads it.
      if (!phone || !answersOnly(open, text)) for (const q of open) if (q.source === "prose") closeQuestion(db, q.id, "host", "he wrote in the chat after it", now());
      passQuestions(db, a.managerId);
    }
    changed([a.managerId]);
    return done;
  });

  const fileProse = (managerId: string, asks: unknown): OwnerQuestion[] => guarded(`the questions in a reply of chat ${managerId}`, [], () => {
    const m = d.reg.list().find((x) => x.id === managerId);
    // The reply to his question about an item would list that item twice.
    if (!m || silent(m) || d.askTurn?.(m.id) || !Array.isArray(asks)) return [];
    const open = openQuestions(db, m.id);
    const known = open.map((q) => q.text);
    // A reply often closes by repeating, in short, what the manager just filed; after he wrote, such words may mean something new.
    const justFiled = open.filter((q) => q.source === "tool" && q.passed === 0 && now() - q.askedAt <= JUST_FILED_MS);
    const over = closedSince(db, m.id, now() - SETTLED_MS);
    let room = OPEN_MAX - known.length;
    const added: OwnerQuestion[] = [];
    for (const x of asks.slice(0, ASKS_MAX) as ({ text?: unknown; recommend?: unknown } | null)[]) {
      const text = typeof x?.text === "string" ? cut(dataLine(x.text), QUESTION_MAX) : "";
      if (!text || known.some((k) => sameQuestion(text, k))) continue;
      const repeated = justFiled.filter((q) => rewords(text, q.text));
      for (const q of repeated) reworded.add(q.id);
      if (repeated.length || room <= 0 || over.some((q) => exactQuestion(text, q.text))) continue;
      const recommend = typeof x?.recommend === "string" ? cut(dataLine(x.recommend), RECOMMEND_MAX) : "";
      added.push(addQuestion(db, { managerId: m.id, project: canonKey(db, m.projectKey, m.cwd), taskId: null, text, recommend: recommend || null, options: [], source: "prose", askedAt: now() }));
      known.push(text);
      room--;
    }
    if (!added.length) return [];
    guarded(`the hint for chat ${m.id}`, undefined, () => void appendAlert(m.id, { kind: "voice", text: FILE_IT }));
    changed([m.id]);
    return added;
  });

  /**
   * One delivery. A failed one keeps its uuid: the registry forgets a refused send (manager.registry.ts `send`), so the next tick
   * may try the same uuid, while one that did arrive is never doubled in this host's life.
   */
  const deliver = async (managerId: string, uuid: string, qs: OwnerQuestion[]): Promise<void> => {
    try {
      const text = answerTurn(qs);
      const m = chatOf(managerId);
      const newest = qs.reduce((a, b) => (b.closedAt! >= a.closedAt! ? b : a));
      if (d.budgetPaused(managerId) || stoppedSince(m, newest) || now() - newest.closedAt! > TURN_MAX_AGE_MS) d.reg.recordExit(managerId, { exit: m.exit ?? null, note: text });
      else await d.reg.send(managerId, text, uuid, "app", [], "owner", { same: true });
      markDelivered(db, uuid, now());
      for (const q of qs) afterStop.delete(q.id);
      failed.delete(managerId);
    } catch (err) {
      const why = msg(err);
      if (failed.get(managerId) !== why) d.log(`questions: the answer to ${qs.map((q) => `Q-${q.id}`).join(", ")} did not reach manager ${managerId}, trying again: ${why}`);
      failed.set(managerId, why);
    }
  };

  /** A chat's answers: a delivery begun before goes again as it was, the rest go as one turn once the newest has had its Undo. */
  const deliverChat = async (managerId: string, qs: OwnerQuestion[]): Promise<void> => {
    sending.add(managerId);
    try {
      const fresh = qs.filter((q) => !q.deliveryUuid);
      const begun = Map.groupBy(qs.filter((q) => q.deliveryUuid), (q) => q.deliveryUuid!);
      if (fresh.length && fresh.every((q) => now() - q.closedAt! >= UNDO_MS)) {
        const uuid = crypto.randomUUID();
        claimDelivery(db, fresh.map((q) => q.id), uuid);
        begun.set(uuid, fresh);
      }
      for (const [uuid, group] of begun) await deliver(managerId, uuid, group);
    } finally {
      sending.delete(managerId);
    }
  };

  const tick = async (): Promise<void> => {
    try {
      sweep();
      const live = new Set(d.reg.list().map((m) => m.id));
      const waiting = Map.groupBy(undelivered(db), (q) => q.managerId);
      await Promise.all([...waiting].filter(([id]) => live.has(id) && !sending.has(id)).map(([id, qs]) => deliverChat(id, qs)));
    } catch (err) {
      d.log(`questions: the tick failed: ${msg(err)}`);
    }
  };

  const verbs: { [V in Verb]: (a: Args<V>) => Result<V> | Promise<Result<V>> } = {
    "questions.ask": ask,
    "questions.list": (a) => ({ items: openQuestions(db, chatOf(a?.managerId).id) }),
    "questions.close": close,
    "questions.answer": answer,
    "questions.undo": undo,
  };
  return { handlers: verbs as HostHandlers, typed, fileProse, tick };
}
