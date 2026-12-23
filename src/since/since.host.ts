import type { Database } from "bun:sqlite";
import { roleTimes } from "../board/journey.host.ts";
import { CliError } from "../cli.error.ts";
import { openDb } from "../db/db.schema.ts";
import type { UiEvent } from "../host/chat.events.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../host/host.types.ts";
import type { WorkerView } from "../host/workers.types.ts";
import { listJobs, MAX_LIMIT as JOBS_MAX } from "../jobs/job.store.ts";
import { jobSubject } from "../jobs/job.types.ts";
import type { NeedsView } from "../needs/needs.types.ts";
import { chatSafe, cleanLine } from "../nodes/nodes.text.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { isPrivate as privateFolder } from "../projects/projects.private.ts";
import { listReminders, MAX_LIMIT as REMINDERS_MAX } from "../reminders/reminder.store.ts";
import { loadSidebar } from "../server/workspace.sidebar.store.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import type { MorningGate } from "../telegram/telegram.notify.ts";
import { arrive, closeSpan, NO_MARK, sinceState, spanOf, type Mark, type SinceState } from "./since.away.ts";
import { factsIn, openNeeds, plainTitle, type FactsDeps } from "./since.facts.ts";
import { dayOf, endOfDay, morningDue, morningText, overnight, type Morning } from "./since.morning.ts";
import { EditLog, slowOf } from "./since.now.ts";
import type { Clash, NowHints, SinceVerbs, SinceView } from "./since.types.ts";

// The host side of "Since you left", the morning summary and the hints of Working now. All of it reads records the app keeps already:
// no model call, and nothing here starts a turn. A note to a manager waits for its next turn (`recordExit`).

/** Clashes are looked for at most this often. */
export const CLASH_EVERY_MS = 60_000;
/** His mark is written at most this often. */
const MARK_EVERY_MS = 60_000;
const FILE_MAX = 200;
const MARK_KEY = "mark";
const MORNING_KEY = "morning";
const NO_HINTS: NowHints = { clashes: [], slow: [] };

export interface SinceDeps {
  /** tasks.db; null when it could not be opened: then there is no card and no summary. */
  db: Database | null;
  reg: {
    list(): (Pick<ManagerRecord, "id" | "cwd"> & Partial<Pick<ManagerRecord, "exit">>)[];
    workerList(id: string): WorkerView[];
    recordExit(id: string, patch: { exit: ManagerRecord["exit"]; note: string }): unknown;
  };
  needs: () => Promise<NeedsView>;
  telegram: () => MorningGate | undefined;
  /** The configured language of the owner; null when none is set. */
  language: () => string | null;
  /** Tells the pages that something changed. */
  changed: () => void;
  log: (line: string) => void;
  /** Test seams. */
  now?: () => number;
  usage?: () => Database;
  isPrivate?: (cwd: string) => boolean;
}

export interface Since {
  handlers: Pick<HostHandlers, keyof SinceVerbs>;
  /** Every host event; only the helpers' file changes matter. */
  onEvent(e: HostEvent): void;
  /** Wraps the pages' own `voice.seen` ping (every device sends it): a click or key means he is here. */
  hear<H extends { "voice.seen"?: (a: { input?: boolean }) => unknown }>(handlers: H): H;
  /** Looks for clashes and sends the morning summary when it is due. Never throws. */
  tick(): Promise<void>;
  dispose(): void;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** The newest look at a chat in the sidebar's document: when he was last here, before the first mark was made. */
function lastSeen(): number | null {
  const times = Object.values(loadSidebar().doc.seen).map((t) => Date.parse(t)).filter((t) => t > 0);
  return times.length ? Math.max(...times) : null;
}

const parseMark = (text: string | null): Mark => (text ? (JSON.parse(text) as Mark) : { ...NO_MARK, here: lastSeen() });

/** What the manager reads at the start of its next turn. */
export const clashNote = (c: Clash, names: readonly string[]): string =>
  chatSafe(`${APP_MARK} ${names.map((n) => cleanLine(n, FILE_MAX)).join(" and ")} are ${names.length > 2 ? "all" : "both"} changing ${cleanLine(c.file, FILE_MAX)} now. Decide who owns it before you merge their work.`);

export function startSince(d: SinceDeps): Since {
  const { db } = d;
  const now = d.now ?? Date.now;
  const isPrivate = d.isPrivate ?? privateFolder;
  const state: SinceState | null = db && sinceState(db);
  let mark: Mark | null = null;
  let markSaved = 0;
  let usage: Database | null = null;
  const edits = new Map<string, EditLog>();
  let clashes = new Map<string, Clash[]>();
  /** Clashes the manager was told about; one that is over may be told again. */
  let told = new Set<string>();
  let looked = -Infinity;
  /** A lasting failure is one line in the log. */
  const logged = new Set<string>();
  let sending = false;

  const complain = (what: string, err: unknown) => {
    const text = `since: ${what} failed: ${msg(err)}`;
    if (!logged.has(text)) d.log(text);
    logged.add(text);
  };
  const markNow = (): Mark => (mark ??= parseMark(state!.get(MARK_KEY)));
  const save = (m: Mark, always: boolean) => {
    mark = m;
    if (!always && now() - markSaved < MARK_EVERY_MS) return;
    markSaved = now();
    state!.set(MARK_KEY, JSON.stringify(m));
  };

  /** He clicked or typed on some device. */
  function here(): void {
    if (!state) return;
    try {
      const was = markNow();
      const next = arrive(was, now());
      save(next, next.open !== was.open);
    } catch (err) {
      complain("keeping when you were last here", err);
    }
  }

  const facts = (): FactsDeps => ({
    db: db!, isPrivate,
    usage: () => {
      try {
        return (usage ??= (d.usage ?? openDb)());
      } catch (err) {
        complain("opening the usage records", err);
        return null;
      }
    },
  });
  const needsNow = async () => {
    const cwds = new Map(d.reg.list().map((m) => [m.id, m.cwd]));
    return openNeeds({ db: db!, isPrivate }, (await d.needs()).items, (id) => cwds.get(id));
  };

  async function get(): Promise<SinceView | null> {
    if (!state) return null;
    const span = spanOf(markNow(), now());
    if (!span) return null;
    const said = factsIn(facts(), span);
    if (!said.finished.count && !said.stuck.count) return null;
    return { span, ...said, newNeeds: (await needsNow()).filter((i) => i.at > span.from && i.at <= span.to).length };
  }

  async function seen(a: SinceVerbs["since.seen"]["args"]): Promise<{ closed: boolean }> {
    if (typeof a?.from !== "number" || !Number.isFinite(a.from)) throw new CliError("from must be a time in milliseconds");
    if (!state) return { closed: false };
    const next = closeSpan(markNow(), a.from, now());
    if (!next) return { closed: false };
    save(next, true);
    d.changed(); // the card goes away on his other devices too
    return { closed: true };
  }

  function hints({ managerId }: SinceVerbs["since.now"]["args"]): NowHints {
    const running = new Set(d.reg.list().some((m) => m.id === managerId) ? d.reg.workerList(managerId).filter((w) => w.status === "running").map((w) => w.taskId) : []);
    if (!running.size) return NO_HINTS;
    return {
      clashes: (clashes.get(managerId) ?? []).filter((c) => c.taskIds.every((id) => running.has(id))),
      slow: db ? slowOf(d.reg.workerList(managerId), roleTimes(db, now()), now()) : [],
    };
  }

  function look(): void {
    if (now() - looked < CLASH_EVERY_MS) return;
    looked = now();
    const found = new Map<string, Clash[]>();
    const known = new Set<string>();
    const chats = new Map(d.reg.list().map((m) => [m.id, m]));
    for (const [id, log] of edits) {
      const m = chats.get(id);
      if (!m) { edits.delete(id); continue; }
      const workers = d.reg.workerList(id);
      const list = log.clashes(workers, m.cwd, now());
      if (list.length) found.set(id, list);
      for (const c of list) {
        const key = JSON.stringify([id, c.file, c.taskIds]);
        known.add(key);
        if (told.has(key)) continue;
        const names = c.taskIds.map((t) => { const w = workers.find((x) => x.taskId === t)!; return `helper ${w.name || w.type} (${t})`; });
        try {
          d.reg.recordExit(id, { exit: m.exit ?? null, note: clashNote(c, names) });
        } catch (err) {
          complain(`telling manager ${id} about two helpers on one file`, err);
        }
      }
    }
    const before = JSON.stringify([...clashes]);
    clashes = found;
    told = known;
    if (JSON.stringify([...clashes]) !== before) d.changed();
  }

  /** What is planned until midnight: his reminders with a time, and jobs. */
  async function planned(t: number): Promise<Morning["plan"]> {
    const today = (iso: string | undefined) => { const at = Date.parse(iso ?? ""); return at > t && at < endOfDay(t) ? at : null; };
    const [reminders, jobs] = await Promise.all([listReminders({ limit: REMINDERS_MAX }), listJobs({ status: "active", limit: JOBS_MAX })]);
    return [
      ...reminders.items.filter((r) => (r.status === "open" || r.status === "snoozed") && !(r.project && isPrivate(r.project))).flatMap((r) => { const at = today(r.due); return at ? [{ at, text: plainTitle(r.text) }] : []; }),
      ...jobs.items.filter((j) => !isPrivate(j.project)).flatMap((j) => { const at = today(j.nextDueAt); return at ? [{ at, text: plainTitle(j.type === "telegram" ? jobSubject(j) : j.brief || jobSubject(j)) }] : []; }),
    ];
  }

  async function morning(): Promise<void> {
    const t = now();
    const gate = d.telegram();
    if (!state || !gate || !morningDue(t, state.get(MORNING_KEY)) || gate.state() !== "go") return;
    const span = overnight(t);
    const said = factsIn(facts(), span);
    const text = morningText({ span, ...said, waits: await needsNow(), plan: await planned(t) }, pickLang(d.language(), lastWords()));
    // Nothing to say: the day is decided too, so it does not go out later when something small ends.
    if (text === null || gate.send(text, dayOf(t))) state.set(MORNING_KEY, dayOf(t));
  }
  /** His last message to a manager: its language stands in when none is set. */
  const lastWords = () => db!.query<{ text: string }, []>("SELECT text FROM task_inbox ORDER BY id DESC LIMIT 1").get()?.text ?? "";

  return {
    handlers: { "since.get": get, "since.seen": seen, "since.now": hints },
    onEvent(e) {
      if (e.type !== "ev" || (e.ev as UiEvent).type !== "worker") return;
      const cwd = d.reg.list().find((m) => m.id === e.managerId)?.cwd;
      if (!cwd) return;
      let log = edits.get(e.managerId);
      if (!log) edits.set(e.managerId, (log = new EditLog()));
      log.hear(e.ev as UiEvent, cwd, now());
    },
    hear(handlers) {
      const inner = handlers["voice.seen"];
      return inner ? { ...handlers, "voice.seen": (a: { input?: boolean }) => { if (a?.input === true) here(); return inner(a); } } : handlers;
    },
    async tick() {
      try {
        look();
      } catch (err) {
        complain("looking for helpers on one file", err);
      }
      if (sending) return;
      sending = true;
      try {
        await morning();
      } catch (err) {
        complain("the morning summary", err);
      } finally {
        sending = false;
      }
    },
    dispose() {
      if (state && mark) save(mark, true);
      usage?.close();
      usage = null;
    },
  };
}
