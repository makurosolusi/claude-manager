import { fetchUsage, runsOutAt, type ParseUsage } from "../claude/connection.quota.ts";
import { shortTokens } from "../claude/connection.tokens.ts";
import type { ConnEntry, ConnQuotaRecord, ConnUsage, ConnWarnLevel } from "../claude/connections.types.ts";
import { fileOnNode } from "./connection.announce.ts";
import type { ConnectionsPort } from "./connections.port.ts";
import { CONNECTIONS_PAGE_VERB, type PrimaryAction } from "./health.ts";

// Asks each proxy how much of a token's quota is used while a chat runs on it, tells the owner at 80% and 95% (dashboard
// notice and Telegram), and lets a "quota used up" mark follow what is really left. Ticked by the host's minute timer.

const MINUTE_MS = 60_000;
const EVERY_MS = 5 * MINUTE_MS;
/** From this share used it is asked every minute, so a fast run does not jump past a warning. */
const CLOSE_SHARE = 0.7;
const UNSUPPORTED_MS = 360 * MINUTE_MS;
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
  /** test-only seams: the call, the parser of its answer and the clock. */
  fetch?: typeof fetch;
  parse?: ParseUsage;
  now?: () => number;
}

export interface QuotaWatch { tick(): Promise<void>; dispose(): void }

interface Schedule { next: number; every: number; marked: boolean; unsupported?: boolean; retryTelegramAt?: Partial<Record<ConnWarnLevel, number>> }

const code = (id: string) => `quota:${id}`;
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number) => `${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
/** One account on one route: entries that share it are asked once and warned once. */
const route = (e: ConnEntry) => (e.baseUrl ?? "").replace(/\/+$/, "").replace(/\/v1$/, "");

export function quotaWatch(d: QuotaWatchDeps): QuotaWatch {
  const now = d.now ?? Date.now;
  /** By token fingerprint and route, so a new token is asked at once. */
  const schedule = new Map<string, Schedule>();
  /** The notices raised by this process (they live in memory only). */
  const shown = new Map<string, { fp: string | null; level: ConnWarnLevel }>();
  let busy = false;
  let disposed = false;

  const marked = (e: ConnEntry) => {
    const h = d.port.health(e, new Date(now()));
    return h.status === "exhausted" && !!h.quota;
  };

  const keyOf = (e: ConnEntry) => `${d.port.fp(e)} ${route(e)}`;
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
    const out = runsOutAt(q.readings ?? [], q.limit, now());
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
    shown.set(e.id, { fp: d.port.fp(e), level });
  };

  /** Takes back the notice of a paused, removed or re-tokened entry, and raises the kept ones again after a restart. */
  const tidy = () => {
    const entries = d.port.list().entries;
    for (const [id, n] of shown) {
      const e = entries.find((x) => x.id === id);
      if (!e || e.paused || d.port.fp(e) !== n.fp) drop(id);
    }
    for (const [e] of groups()) {
      const q = d.port.quotaKept(e!);
      if (q?.warned && !shown.has(e!.id)) raise(e!, q.warned, text(e!, q).body);
    }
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
      if (level) shown.set(lead.id, { fp: d.port.fp(lead), level });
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

  const check = async (members: ConnEntry[]) => {
    const lead = members[0]!;
    const key = keyOf(lead);
    const isMarked = members.some(marked);
    if (!isMarked && !members.some((m) => d.running().has(m.id))) return;
    const s = schedule.get(key) ?? { next: 0, every: EVERY_MS, marked: false };
    schedule.set(key, s);
    if (isMarked && !s.marked && !s.unsupported) s.next = 0;
    s.marked = isMarked;
    if (now() < s.next) return;
    const answer = await fetchUsage(lead, { fetch: d.fetch, parse: d.parse, now: now() });
    if (disposed) return;
    s.unsupported = answer === "unsupported";
    if (answer === "unsupported") return void (s.next = now() + UNSUPPORTED_MS);
    if (answer === "retry") return void (s.next = now() + s.every);
    // The list may have changed during the call: the numbers belong only to who still has this token, route and no pause.
    const still = groups().find((g) => keyOf(g[0]!) === key);
    if (!still) return;
    const at = new Date(now());
    const back = still.filter((m) => d.port.quotaRead(m, answer.usage, at) === "back");
    if (back[0]) d.onBack(back[0]);
    s.marked = still.some(marked);
    s.every = !s.marked && answer.usage.used >= CLOSE_SHARE * answer.usage.limit ? MINUTE_MS : EVERY_MS;
    s.next = now() + s.every;
    warn(still, answer.usage, s);
  };

  return {
    async tick() {
      if (busy || disposed) return;
      busy = true;
      try {
        tidy();
        await Promise.all(groups().map((g) => check(g).catch((err: unknown) => d.log(`connections: quota check of ${g[0]!.name} failed: ${err instanceof Error ? err.message : String(err)}`))));
      } finally {
        busy = false;
      }
    },
    dispose: () => void (disposed = true),
  };
}
