import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";
import type { WorkView } from "../board/work.state.ts";
import { readSessions } from "../browser/browser.registry.ts";
import { CliError } from "../cli.error.ts";
import type { Approval } from "../host/approvals.ts";
import type { HostHandlers } from "../host/host.socket.ts";
import type { HostEvent, ManagerRecord } from "../host/host.types.ts";
import { getRun } from "../jobs/job.ledger.ts";
import { listJobs, MAX_LIMIT } from "../jobs/job.store.ts";
import { jobSubject } from "../jobs/job.types.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../peers/peers.db.ts";
import { reviewId } from "../peers/peers.review.command.ts";
import { listReview } from "../peers/peers.review.ts";
import { readRequests } from "../policy/policy.requests.store.ts";
import { BY_RE, type Finish, type FinishAsk } from "../tasks/tasks.finish.ts";
import { newestPicks, openQuestions } from "../tasks/questions.store.ts";
import { requestOf } from "../tasks/tasks.store.ts";
import { isOpen, OPEN_STATUSES } from "../tasks/tasks.types.ts";
import { browserName, needsYouReason } from "../web/lib/browser.view.ts";
import { storedAsks } from "./needs.ask.host.ts";
import { buildNeeds, DISMISSED, PUT_OFF, type NeedsSources } from "./needs.build.ts";
import type { NeedKind, NeedsVerbs, NeedsView } from "./needs.types.ts";

// The "Needs you" list in the host (docs/plans/improve-backbone.md §3, §6): reads every source, keeps what he put off, and tells the
// pages when something changed. What is a file or another database (browsers, friends' requests, jobs) and the finished requests are
// read once per tick, the rest at every read, so the list is never more than one tick old.

export const NEEDS_TICK_MS = 10_000;
/** Changes are told together after this long, so a burst is one event. */
export const WORK_COLLECT_MS = 250;
const KEYS_MAX = 200;
const KEY_MAX = 200;
const PICKS_MAX = 200;
const TONIGHT_HOUR = 19;
const TOMORROW_HOUR = 9;

/** What a key's first word stands for. */
const KIND_OF: Record<string, NeedKind> = {
  approval: "approval", policy: "approval", browser: "browser", question: "question", task: "question", crash: "crash", budget: "budget", friend: "friend", job: "job", finished: "finished",
};

export interface NeedsDeps {
  /** tasks.db; null when it could not be opened: questions and finished requests are then missing, and the list says so. */
  db: Database | null;
  managers: () => Pick<ManagerRecord, "id" | "sessionId" | "unattended" | "resumeAt">[];
  /** Pending approvals of every chat. */
  approvals: () => Approval[];
  /** The state of a chat (`startBoard`); undefined when a fact could not be read. */
  state: (id: string) => WorkView | undefined;
  finish: Pick<Finish, "asks" | "closed">;
  emit: (e: HostEvent) => void;
  log: (line: string) => void;
  /** Test seams. */
  now?: () => number;
  later?: (fn: () => void, ms: number) => unknown;
}

export interface Needs {
  handlers: Pick<HostHandlers, "needs.list" | "needs.snooze">;
  /** The list, for other parts of the host. */
  view(): Promise<NeedsView>;
  /** Something changed for these chats (none = for no chat in particular): one `work` event follows. */
  changed(managerIds: readonly string[]): void;
  /** Reads the slow sources again and tells the pages when the list differs. Never throws. */
  tick(): Promise<void>;
  dispose(): void;
}

type Slow = Pick<NeedsSources, "browsers" | "friends" | "jobs" | "finished">;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const epoch = (iso: string): number => Date.parse(iso) || 0;
const marks = (n: number) => Array(n).fill("?").join(",");

/** 19:00 today (or the next one once that passed), 09:00 tomorrow, on this computer's clock. */
export function snoozeEnd(until: "tonight" | "tomorrow", now: number): number {
  const t = new Date(now);
  if (until === "tomorrow") return new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, TOMORROW_HOUR).getTime();
  const tonight = new Date(t.getFullYear(), t.getMonth(), t.getDate(), TONIGHT_HOUR).getTime();
  return tonight > now ? tonight : new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1, TONIGHT_HOUR).getTime();
}

/** Friends' requests for work that wait for his yes: the rule of the Inbox (`asksWork`), without the friends' words. */
function friendsAsking(now: number): NeedsSources["friends"] {
  if (!existsSync(peersDbPath())) return [];
  const db = openPeersDb();
  try {
    const waiting = listReview(db).filter((r) => !!r.ask && r.expiresAt > now);
    const names = new Map(waiting.length ? listContacts(db).map((c) => [c.deviceId, c.name]) : []);
    return waiting.map((r) => ({ id: reviewId(r), name: names.get(r.fromDevice) ?? null, at: r.at }));
  } finally {
    db.close();
  }
}

/** Jobs whose last run failed; `failStreak` spares reading the run of every other one. */
async function failedJobs(): Promise<NeedsSources["jobs"]> {
  const failing = (await listJobs({ limit: MAX_LIMIT })).items.filter((j) => j.failStreak > 0 && j.lastRunId);
  return failing.flatMap((j) => {
    const r = getRun(j.lastRunId!);
    if (r?.status !== "failed" && r?.status !== "timeout") return [];
    const does = jobSubject(j, Infinity);
    return [{ id: j.id, runId: r.id, subject: j.type === "telegram" || j.type === "ask" || !j.brief.trim() ? does : `${does}: ${j.brief}`, timeout: r.status === "timeout", managerId: r.managerId || null, at: epoch(r.startedAt) }];
  });
}

export function startNeeds(d: NeedsDeps): Needs {
  const { db } = d;
  const now = d.now ?? Date.now;
  const later = d.later ?? ((fn: () => void, ms: number) => setTimeout(fn, ms).unref());
  /** Failures logged: a lasting one is one line, not one per read. */
  const logged = new Set<string>();
  let slow: Slow | null = null;
  let slowPartial = new Set<NeedKind>();
  let reading: Promise<void> | null = null;
  let shown = "";
  let waiting: Set<string> | null = null;
  let disposed = false;

  /** One source; when it cannot be read its kind is named in `partial` and `keep` stands in for it. */
  async function read<T>(kind: NeedKind, partial: Set<NeedKind>, keep: T, fn: () => T | Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      partial.add(kind);
      const text = `needs: reading what waits on the owner (${kind}) failed: ${msg(err)}`;
      if (!logged.has(text)) d.log(text);
      logged.add(text);
      return keep;
    }
  }

  /** The Claude session that opened a browser, as the id of its chat. */
  const chatOf = (session: string | null): string | null => d.managers().find((m) => session !== null && (m.id === session || m.sessionId === session))?.id ?? null;

  const readSlow = (): Promise<void> => (reading ??= (async () => {
    const partial = new Set<NeedKind>();
    const old: Slow = slow ?? { browsers: [], friends: [], jobs: [], finished: [] };
    const [browsers, friends, jobs, finished] = await Promise.all([
      read("browser", partial, old.browsers, () => readSessions().flatMap((s) => {
        const why = needsYouReason(s);
        return why ? [{ id: s.id, managerId: chatOf(s.attached?.callerId ?? s.owner.callerId), name: browserName(s), agent: s.startedBy === "owner" ? null : s.owner.agent, why, at: s.needsYouAt ?? s.createdAt }] : [];
      })),
      read("friend", partial, old.friends, () => friendsAsking(now())),
      read("job", partial, old.jobs, failedJobs),
      read("finished", partial, old.finished, () => {
        const { items, complete } = d.finish.asks();
        if (!complete) partial.add("finished");
        return items;
      }),
    ] satisfies [Promise<Slow["browsers"]>, Promise<Slow["friends"]>, Promise<Slow["jobs"]>, Promise<Slow["finished"]>]);
    slow = { browsers, friends, jobs, finished };
    slowPartial = partial;
  })().finally(() => { reading = null; }));

  /** What was offered at the last tick and is still open: a request he just closed leaves the card at once. */
  const stillOpen = (items: readonly FinishAsk[]): FinishAsk[] => {
    if (!db || !items.length) return [];
    const open = new Set(db.query<{ id: number }, SQLQueryBindings[]>(`SELECT id FROM tasks WHERE status IN (${marks(OPEN_STATUSES.length)}) AND id IN (${marks(items.length)})`).all(...OPEN_STATUSES, ...items.map((i) => i.id)).map((r) => r.id));
    return items.filter((i) => open.has(i.id));
  };

  /** Open tasks parked on him (tasks.parked.ts takes them off him when he acts), but for one whose question is open, or was answered after the task last changed. */
  const parked = (tasks: Database): NeedsSources["parked"] => tasks.query<NeedsSources["parked"][number], SQLQueryBindings[]>(`SELECT id, manager_id AS managerId, title, status, why, updated_at AS at FROM tasks t
    WHERE assignee_name = 'owner' AND status IN (${marks(OPEN_STATUSES.length)})
      AND NOT EXISTS (SELECT 1 FROM owner_questions q WHERE q.task_id = t.id AND (q.state = 'open' OR (q.state = 'answered' AND q.closed_at >= t.updated_at)))`).all(...OPEN_STATUSES);

  /** One matter is one item: a step left over from a closed request is gone, and a request is left out while a step of it is listed (`shown`). */
  function matters(tasks: Database, put: ReadonlyMap<string, number>): { parked: NeedsSources["parked"]; shown: ReadonlySet<number> } {
    const shown = new Set<number>();
    const all = parked(tasks).filter((p) => {
      const request = requestOf(tasks, p.id);
      if (!request || request.id === p.id) return true;
      if (!isOpen(request.status)) return false;
      if (put.get(`task:${p.id}`) !== DISMISSED) shown.add(request.id); // a dismissed step is not seen, so its request must be
      return true;
    });
    return { parked: all.filter((p) => !shown.has(p.id)), shown };
  }

  const snoozes = (): Map<string, number> => new Map(db ? db.query<{ key: string; until: number }, []>("SELECT key, until FROM needs_snooze").all().map((r) => [r.key, r.until]) : []);

  async function view(): Promise<NeedsView> {
    if (!slow) await readSlow();
    const t = now();
    const partial = new Set(slowPartial);
    const noDb = () => { throw new Error("tasks.db could not be opened"); };
    const managers = d.managers();
    const chats = managers.filter((m) => !m.unattended).flatMap((m) => { // a job's own session shows as its job
      const state = d.state(m.id);
      if (!state) partial.add("crash").add("budget");
      return state ? [{ id: m.id, view: state, resumes: epoch(m.resumeAt ?? "") > t }] : [];
    });
    const put = await read("question", partial, new Map<string, number>(), snoozes);
    const steps = await read("question", partial, { parked: [], shown: new Set<number>() }, () => (db ? matters(db, put) : noDb()));
    return buildNeeds({
      approvals: await read("approval", partial, [], d.approvals),
      requests: await read("approval", partial, [], () => readRequests().filter((r) => r.status === "pending")),
      questions: await read("question", partial, [], () => (db ? managers.flatMap((m) => openQuestions(db, m.id)) : noDb())),
      parked: steps.parked,
      chats, ...slow!,
      finished: await read("finished", partial, [], () => stillOpen(slow!.finished).filter((f) => !steps.shown.has(f.id))),
      closed: await read("finished", partial, [], () => d.finish.closed()),
      asks: await read("question", partial, [], () => (db ? storedAsks(db) : noDb())),
      picks: await read("question", partial, [], () => (db ? newestPicks(db, PICKS_MAX) : noDb())),
      partial: [...partial],
    }, put, t);
  }

  function changed(managerIds: readonly string[]): void {
    if (disposed) return;
    if (waiting) return void managerIds.forEach((id) => waiting!.add(id));
    waiting = new Set(managerIds);
    later(() => {
      const ids = [...waiting!];
      waiting = null;
      if (!disposed) d.emit({ type: "work", id: crypto.randomUUID(), managerIds: ids });
    }, WORK_COLLECT_MS);
  }

  async function tick(): Promise<void> {
    try {
      await readSlow();
      const { at: _now, ...rest } = await view();
      const next = JSON.stringify(rest);
      if (next !== shown) changed([]);
      shown = next;
    } catch (err) {
      d.log(`needs: the tick failed: ${msg(err)}`);
    }
  }

  function snooze(a: NeedsVerbs["needs.snooze"]["args"]): NeedsVerbs["needs.snooze"]["result"] {
    if (!db) throw new CliError("tasks unavailable: tasks.db could not be opened", 503, "server");
    if (typeof a?.by !== "string" || !BY_RE.test(a.by)) throw new CliError('by must be "owner:<device id|loopback>" or "telegram:<id>": only the owner puts these off');
    const { until } = a;
    if (until !== null && until !== "tonight" && until !== "tomorrow" && until !== "dismiss") throw new CliError('until must be "tonight", "tomorrow", "dismiss" or null');
    if (!Array.isArray(a.keys) || !a.keys.length || a.keys.length > KEYS_MAX) throw new CliError(`keys must be a list of 1 to ${KEYS_MAX}`);
    for (const key of a.keys) {
      const kind = typeof key === "string" && key.length <= KEY_MAX ? KIND_OF[key.split(":")[0]!] : undefined;
      if (!kind) throw new CliError(`unknown key ${String(key).slice(0, 40)}`);
      if (until !== null && !PUT_OFF[kind][until === "dismiss" ? "dismiss" : "later"]) throw new CliError(`${until === "dismiss" ? "dismissing" : "putting off"} is not possible for "${kind}"`);
    }
    const end = until === null ? null : until === "dismiss" ? DISMISSED : snoozeEnd(until, now());
    db.transaction(() => {
      db.run("DELETE FROM needs_snooze WHERE until <= ?", [now()]);
      for (const key of a.keys) {
        if (end === null) db.run("DELETE FROM needs_snooze WHERE key = ?", [key]);
        else db.run("INSERT INTO needs_snooze (key, until, by) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET until = excluded.until, by = excluded.by", [key, end, a.by]);
      }
    }).immediate();
    changed([]);
    return { until: end };
  }

  return { handlers: { "needs.list": view, "needs.snooze": snooze }, view, changed, tick, dispose: () => { disposed = true; } };
}
