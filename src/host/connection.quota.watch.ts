import { CENTRAL_WINDOWS, fetchUsage, routeOf, runsOutAt, windowLive } from "../claude/connection.quota.ts";
import { shortTokens } from "../claude/connection.tokens.ts";
import type { ConnCentralReading, ConnCentralRecord, ConnEntry, ConnQuotaRecord, ConnTold, ConnUsage, ConnWarnLevel, ConnWindowKey } from "../claude/connections.types.ts";
import { fileOnNode } from "./connection.announce.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import { CONNECTIONS_PAGE_VERB, type PrimaryAction } from "./health.ts";

// Asks each proxy how much of a token's quota is used while a chat runs on it, tells the owner at 80% and 95% (dashboard
// notice and Telegram), and lets a "quota used up" mark follow what is really left. The same answer says how full the
// central Claude account behind the proxy is: that is told once per route and window, and marks nothing. Ticked by the
// host's minute timer; an open card asks the same way through `look`.

const MINUTE_MS = 60_000;
const EVERY_MS = 5 * MINUTE_MS;
/** From this share used it is asked every minute, so a fast run does not jump past a warning. */
const CLOSE_SHARE = 0.7;
const UNSUPPORTED_MS = 360 * MINUTE_MS;
/** A proxy whose numbers are this fresh still counts: while it is redeployed it answers 404 or a web page for a moment. */
const COUNTED_MS = 10 * MINUTE_MS;
/** A token the admin paused (403) may be lifted any time. */
const PAUSED_MS = 30 * MINUTE_MS;
/** A look asks the proxy again only when the last ask began this long ago. */
const LOOK_EVERY_MS = 12_000;
/** After no answer a look leaves the proxy alone this long. */
const LOOK_RETRY_MS = MINUTE_MS;
/** What a look waits for the proxy; then it says how the last ask ended, and this one is applied when it arrives. */
const LOOK_WAIT_MS = 2_500;
const RETRY_TELEGRAM_MS = 10 * MINUTE_MS;
/** A warning is taken back once the share is more than this many points under it, so it does not flap. */
const CLEAR_POINTS = 5;

export interface QuotaWatchDeps {
  port: ConnectionsPort;
  /** Ids of the entries a chat runs on now. */
  running: () => ReadonlySet<string>;
  /** A "quota used up" mark ended on `entry`: waiting chats can go. */
  onBack: (entry: ConnEntry) => void;
  log: (line: string) => void;
  language: () => "id" | "en";
  notice?: (code: string, message: string, action?: PrimaryAction) => void;
  withdraw?: (code: string) => void;
  telegram?: (title: string, body: string) => string | void | undefined;
  /** test-only seams: the call and the clock. */
  fetch?: typeof fetch;
  now?: () => number;
}

export interface QuotaWatch {
  tick(): Promise<void>;
  /** Asks about `entry` now, chat running or not, and says how the proxy answered. */
  look(entry: ConnEntry): Promise<ConnTold>;
  dispose(): void;
}

interface Schedule {
  next: number; every: number; marked: boolean; unsupported?: boolean; retryTelegramAt?: Partial<Record<ConnWarnLevel, number>>;
  /** When the last ask began, how it was answered, and until when a look does not ask again. */
  asked: number; told: ConnTold; held: number;
  /** The ask on its way: one at a time, shared by the timer and every look. */
  call?: Promise<ConnTold>;
}

const code = (id: string) => `quota:${id}`;
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
const centralCode = (route: string) => `central:${route}`;
const levelOf = (pct: number): ConnWarnLevel | null => (pct >= 95 ? 95 : pct >= 80 ? 80 : null);

/** "Akun Claude pusat ... sudah 82% dari batas 5 jam." for the windows of `record` named by `keys`; 7 d gives the day too. */
function centralText(lang: "id" | "en", names: string[], record: ConnCentralRecord, keys: ConnWindowKey[], now: number) {
  const id = lang === "id";
  const and = id ? " dan " : " and ";
  const span = (k: ConnWindowKey) => (k === "fiveHour" ? (id ? "5 jam" : "5-hour") : id ? "7 hari" : "7-day");
  const share = keys.map((k) => (id ? `${Math.floor(record[k]!.pct)}% dari batas ${span(k)}` : `${Math.floor(record[k]!.pct)}% of its ${span(k)} limit`)).join(and);
  const resets = keys.flatMap((k) => {
    const at = Date.parse(record[k]!.resetsAt ?? "");
    if (!(at > now)) return [];
    const day = k === "sevenDay" ? `${new Date(at).toLocaleDateString(id ? "id-ID" : "en-US", { weekday: "long", day: "numeric", month: "short" })} ` : "";
    const which = keys.length === 1 ? (id ? "Batas itu" : "That limit") : id ? `Batas ${span(k)}` : `The ${span(k)} limit`;
    return [id ? `${which} pulih sekitar ${day}jam ${clock(at)}.` : `${which} resets around ${day}${clock(at)}.`];
  });
  const who = names.join(and);
  return {
    title: id ? "Akun Claude pusat hampir penuh" : "Central Claude account almost full",
    body: [
      id ? `Akun Claude pusat yang dipakai ${who} sudah ${share}.` : `The central Claude account used by ${who} is at ${share}.`,
      ...resets,
      id ? "Kalau batasnya tercapai, chat lewat koneksi ini bisa berhenti walau kuota Anda masih ada." : "When the limit is reached, chats on this connection can stop even with quota left.",
    ].join(" "),
  };
}

export function quotaWatch(d: QuotaWatchDeps): QuotaWatch {
  const now = d.now ?? Date.now;
  /** By token fingerprint and route, so a new token is asked at once. */
  const schedule = new Map<string, Schedule>();
  /** The notices raised by this process (they live in memory only). */
  const shown = new Map<string, { key: string; level: ConnWarnLevel }>();
  /** The central notices raised, by route: the windows and levels they say. */
  const shownCentral = new Map<string, string>();
  const centralRetryAt = new Map<string, number>();
  let busy = false;
  let disposed = false;

  const marked = (e: ConnEntry) => {
    const h = d.port.health(e, new Date(now()));
    return h.status === "exhausted" && !!h.quota;
  };

  const keyOf = (e: ConnEntry) => `${d.port.fp(e)} ${routeOf(e)}`;
  const groups = (): ConnEntry[][] => {
    const all = new Map<string, ConnEntry[]>();
    for (const e of d.port.list().entries) {
      if (e.kind !== "token" || !e.token || !e.baseUrl || e.paused || e.api === "openai") continue;
      const key = keyOf(e);
      all.set(key, [...(all.get(key) ?? []), e]);
    }
    return [...all.values()];
  };

  const text = (e: ConnEntry, q: ConnQuotaRecord) => {
    const lang = d.language();
    const pct = Math.min(100, Math.floor((q.used / q.limit) * 100));
    const left = shortTokens(Math.max(0, q.limit - q.used), lang);
    const out = runsOutAt(q.readings ?? [], q.limit, now(), { used: q.used, at: Date.parse(q.at) });
    return lang === "id"
      ? { title: "Kuota Claude hampir habis", body: `Kuota ${e.name} sudah ${pct}% terpakai, sisa ${left} token.${out ? ` Perkiraan habis sekitar jam ${clock(out)}.` : ""} Reset atau tambah kuotanya supaya chat tidak berhenti.` }
      : { title: "Claude quota almost used up", body: `${e.name} has used ${pct}% of its quota, ${left} tokens left.${out ? ` It may run out around ${clock(out)}.` : ""} Reset it or add quota so your chats don't stop.` };
  };

  const drop = (id: string) => {
    d.withdraw?.(code(id));
    shown.delete(id);
  };

  const raise = (e: ConnEntry, level: ConnWarnLevel, body: string) => {
    if (shown.get(e.id)?.level === level) return;
    d.withdraw?.(code(e.id));
    d.notice?.(code(e.id), body, { label: "Open Connections", verb: CONNECTIONS_PAGE_VERB, args: {} });
    shown.set(e.id, { key: keyOf(e), level });
  };

  /** The connections of each route: they share one central account. */
  const routes = (): Map<string, ConnEntry[]> => {
    const all = new Map<string, ConnEntry[]>();
    for (const e of groups().flat()) all.set(routeOf(e), [...(all.get(routeOf(e)) ?? []), e]);
    return all;
  };

  const dropCentral = (route: string) => {
    d.withdraw?.(centralCode(route));
    shownCentral.delete(route);
  };

  /** The windows of `record` at a warning level that have not reset since they were read. */
  const full = (record: ConnCentralRecord, also: ConnWindowKey[] = []) =>
    CENTRAL_WINDOWS.filter((k) => record[k] && (record[k].warned || also.includes(k)) && windowLive(k, record[k], now()));

  const raiseCentral = (route: string, members: ConnEntry[], record: ConnCentralRecord, keys: ConnWindowKey[]) => {
    // The level told, not the latest reading's: going back and forth around 80 or 95 must not raise it again.
    const said = keys.map((k) => `${k} ${Math.max(record[k]!.warned ?? 0, levelOf(record[k]!.pct) ?? 0)}`).join();
    if (shownCentral.get(route) === said) return;
    d.withdraw?.(centralCode(route));
    d.notice?.(centralCode(route), centralText(d.language(), members.map((m) => m.name), record, keys, now()).body, { label: "Open Connections", verb: CONNECTIONS_PAGE_VERB, args: {} });
    shownCentral.set(route, said);
  };

  /**
   * Takes back the notice of a paused, removed, re-tokened or re-routed entry (a central one: of a route with no connection
   * left, or whose windows have reset), and raises the kept ones again after a restart.
   */
  const tidy = () => {
    const entries = d.port.list().entries;
    for (const [id, n] of shown) {
      const e = entries.find((x) => x.id === id);
      if (!e || e.paused || keyOf(e) !== n.key) drop(id);
    }
    for (const [e] of groups()) {
      const q = d.port.quotaKept(e!);
      if (q?.warned && !shown.has(e!.id)) raise(e!, q.warned, text(e!, q).body);
    }
    const live = routes();
    for (const route of shownCentral.keys()) {
      const record = live.has(route) ? d.port.centralKept(route) : null;
      if (!record || !CENTRAL_WINDOWS.some((k) => record[k] && windowLive(k, record[k], now()))) dropCentral(route);
    }
    for (const [route, members] of live) {
      const record = d.port.centralKept(route);
      if (record && !shownCentral.has(route) && full(record).length) raiseCentral(route, members, record, full(record));
    }
  };

  /**
   * Keeps what was read of the central account and tells the owner when a window reaches 80% or 95%. A window it did not
   * say stays as it was. A warning is taken back quietly once its window has reset or is well under it.
   */
  const warnCentral = (route: string, members: ConnEntry[], reading: ConnCentralReading) => {
    const record: ConnCentralRecord = { ...d.port.centralKept(route) };
    const due: ConnWindowKey[] = [];
    let takenBack = false;
    for (const k of CENTRAL_WINDOWS) {
      const got = reading[k];
      if (!got) continue;
      const was = record[k];
      let warned = was?.warned;
      const reset = !!was?.resetsAt && Date.parse(was.resetsAt) <= now() && got.resetsAt !== was.resetsAt;
      if (warned && (reset || got.pct < warned - CLEAR_POINTS)) {
        warned = reset ? undefined : (levelOf(got.pct) ?? undefined);
        takenBack = true;
      }
      record[k] = { ...got, at: new Date(now()).toISOString(), ...(warned ? { warned } : {}) };
      const level = levelOf(got.pct);
      if (level && level > (warned ?? 0)) due.push(k);
    }
    if (takenBack) dropCentral(route);
    const ready = due.filter((k) => (centralRetryAt.get(`${route} ${k} ${levelOf(record[k]!.pct)}`) ?? 0) <= now());
    const keys = full(record, due);
    if (keys.length) raiseCentral(route, members, record, keys);
    else dropCentral(route);
    if (ready.length) {
      const { title, body } = centralText(d.language(), members.map((m) => m.name), record, ready, now());
      if (tell(title, body)) {
        for (const k of ready) record[k]!.warned = levelOf(record[k]!.pct)!;
        d.log(`connections: the central Claude account of ${members[0]!.name} is almost full; the owner is told`);
      } else for (const k of ready) centralRetryAt.set(`${route} ${k} ${levelOf(record[k]!.pct)}`, now() + RETRY_TELEGRAM_MS);
    }
    d.port.setCentral(route, record);
  };

  const tell = (title: string, body: string): boolean => {
    try {
      return fileOnNode(d.telegram?.(title, body) || undefined, title, body, d.log) !== "refused";
    } catch (err) {
      d.log(`connections: quota Telegram failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  const warn = (members: ConnEntry[], usage: ConnUsage, s: Schedule) => {
    const lead = members[0]!;
    const level: ConnWarnLevel | null = usage.used * 100 >= 95 * usage.limit ? 95 : usage.used * 100 >= 80 * usage.limit ? 80 : null;
    const warned = Math.max(0, ...members.map((m) => d.port.quotaKept(m)?.warned ?? 0));
    const keep = (to: ConnWarnLevel | null) => members.forEach((m) => d.port.setQuotaWarned(m, to));
    if (warned && usage.used * 100 < (warned - CLEAR_POINTS) * usage.limit) {
      keep(level);
      members.forEach((m) => drop(m.id));
      if (level) shown.set(lead.id, { key: keyOf(lead), level });
      return;
    }
    if (!level || level <= warned) return;
    // Already used up and marked: the switch notice told him.
    if (members.some(marked)) return keep(level);
    if ((s.retryTelegramAt?.[level] ?? 0) > now()) return;
    const q = d.port.quotaKept(lead);
    if (!q) return;
    const { title, body } = text(lead, q);
    raise(lead, level, body);
    if (!tell(title, body)) return void (s.retryTelegramAt = { ...s.retryTelegramAt, [level]: now() + RETRY_TELEGRAM_MS });
    keep(level);
    d.log(`connections: ${lead.name} has used ${Math.floor((usage.used / usage.limit) * 100)}% of its quota; the owner is told`);
  };

  const scheduleOf = (key: string): Schedule => {
    const s = schedule.get(key) ?? { next: 0, every: EVERY_MS, marked: false, asked: -Infinity, told: "late" as const, held: 0 };
    schedule.set(key, s);
    return s;
  };

  /** Asks the proxy about `members` (one token and route) and applies the answer. */
  const apply = async (members: ConnEntry[], s: Schedule): Promise<ConnTold> => {
    const lead = members[0]!;
    const key = keyOf(lead);
    s.asked = now();
    s.marked = members.some(marked);
    const got = await fetchUsage(lead, { fetch: d.fetch });
    if (disposed) return "late";
    const answer = got === "unsupported" && now() - Date.parse(d.port.quotaKept(lead)?.at ?? "") < COUNTED_MS ? "retry" : got;
    s.unsupported = answer === "unsupported" || answer === "paused";
    s.held = 0;
    if (answer === "unsupported") return (s.held = s.next = now() + UNSUPPORTED_MS), "untold";
    if (answer === "paused") return (s.held = s.next = now() + PAUSED_MS), "paused";
    if (answer === "retry") {
      s.held = now() + LOOK_RETRY_MS;
      s.next = now() + s.every;
      return "late";
    }
    // The list may have changed during the call: the numbers belong only to who still has this token, route and no pause.
    const still = groups().find((g) => keyOf(g[0]!) === key);
    if (!still) return "late";
    const { quota, central } = answer.usage;
    const at = new Date(now());
    const back = quota ? still.filter((m) => d.port.quotaRead(m, quota, at) === "back") : [];
    if (back[0]) d.onBack(back[0]);
    s.marked = still.some(marked);
    const counted = quota === "unlimited" ? null : quota;
    const close = (!!counted && counted.used >= CLOSE_SHARE * counted.limit) || CENTRAL_WINDOWS.some((k) => (central[k]?.pct ?? 0) >= CLOSE_SHARE * 100);
    s.every = !s.marked && close ? MINUTE_MS : EVERY_MS;
    s.next = now() + s.every;
    if (counted) warn(still, counted, s);
    else if (quota === "unlimited") still.forEach((m) => drop(m.id));
    const sharing = routes().get(routeOf(lead));
    if (sharing) warnCentral(routeOf(lead), sharing, central);
    return quota === "unlimited" ? "unlimited" : counted ? "quota" : "untold";
  };

  const failed = (name: string, err: unknown) => d.log(`connections: quota check of ${name} failed: ${err instanceof Error ? err.message : String(err)}`);

  const ask = (members: ConnEntry[], s: Schedule): Promise<ConnTold> =>
    (s.call ??= apply(members, s)
      .catch((err: unknown): ConnTold => (failed(members[0]!.name, err), "late"))
      .then((told) => (s.told = told))
      .finally(() => (s.call = undefined)));

  /** The timer's turn: only while a chat runs on it or it is marked used up, and when due. */
  const check = async (members: ConnEntry[]) => {
    const isMarked = members.some(marked);
    if (!isMarked && !members.some((m) => d.running().has(m.id))) return;
    const s = scheduleOf(keyOf(members[0]!));
    if (isMarked && !s.marked && !s.unsupported) s.next = 0;
    s.marked = isMarked;
    if (now() >= s.next) await ask(members, s);
  };

  return {
    async tick() {
      if (busy || disposed) return;
      busy = true;
      try {
        tidy();
        await Promise.all(groups().map((g) => check(g).catch((err: unknown) => failed(g[0]!.name, err))));
      } finally {
        busy = false;
      }
    },
    async look(entry) {
      if (entry.paused) return "paused";
      const members = groups().find((g) => keyOf(g[0]!) === keyOf(entry));
      if (!members) return "untold";
      if (disposed) return "late";
      const s = scheduleOf(keyOf(entry));
      if (!s.call && (now() - s.asked < LOOK_EVERY_MS || now() < s.held)) return s.told;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = new Promise<ConnTold>((done) => void (timer = setTimeout(() => done(s.told), LOOK_WAIT_MS)));
      return Promise.race([ask(members, s), waited]).finally(() => clearTimeout(timer));
    },
    dispose: () => void (disposed = true),
  };
}
