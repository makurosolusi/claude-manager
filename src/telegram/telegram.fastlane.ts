import type { WorkerView } from "../host/workers.types.ts";
import type { HostArgs, HostResult, HostVerb } from "../host/host.types.ts";
import { machineName } from "../host/manager.label.ts";
import type { OutboxItem } from "../nodes/nodes.types.ts";
import { isStatusQuestion } from "./telegram.fastlane.match.ts";
import { configuredLanguage, pickLang, type OwnerLang } from "./telegram.lang.ts";
import { senderHeader } from "./telegram.sender.ts";

// Fast lane: a plain status question from the owner is answered by the host at once, from live data it already holds
// (the tasks store, the worker registry, the relay's running turn, the last node report). It never spawns or waits on
// the network, and the message is not forwarded to the manager, so a busy manager cannot hold the answer up.

/** Most workers listed in the answer. */
export const FASTLANE_WORKERS_MAX = 5;
/** Longest task title or prompt quoted per line. */
const QUOTE_MAX = 80;
const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;

export interface FastLaneDeps {
  /** The manager that receives owner messages; null when there is none. */
  target: () => string | null;
  /** A host verb through its normal handler (`tasks.digest`, `workers.list`). */
  call: <V extends HostVerb>(verb: V, args: HostArgs<V>) => Promise<HostResult<V>>;
  nameOf: (managerId: string) => string;
  /** What the manager's running turn is about (relay.doing); null when idle. */
  doing: (managerId: string) => string | null;
  /** Owner messages still waiting for an answer (relay.pending). */
  queued: () => number;
  /** The configured owner language (`ownerLanguage`); default: read from the config. */
  language?: () => string | null;
  machine?: () => string;
  now: () => number;
  log: (line: string) => void;
}

export interface FastLane {
  /** The host's own answer when `text` is only a status question; null otherwise (the text goes to the manager). */
  answer(text: string): Promise<string | null>;
  /** Remembers the newest report a remote node sent (for the "last node report" line). */
  noteReports(node: string, items: readonly OutboxItem[]): void;
}

const quote = (s: string) => (s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX - 1)}…` : s).replace(/\s+/g, " ").trim();

/** "5 min ago" / "5 mnt lalu"; "just now" under a minute. */
function age(l: OwnerLang, ms: number): string {
  const id = l === "id";
  if (ms < MIN_MS) return id ? "baru saja" : "just now";
  if (ms < HOUR_MS) return id ? `${Math.round(ms / MIN_MS)} mnt lalu` : `${Math.round(ms / MIN_MS)} min ago`;
  return id ? `${Math.round(ms / HOUR_MS)} jam lalu` : `${Math.round(ms / HOUR_MS)} h ago`;
}

/** The fast-lane catalog by language. */
function words(l: OwnerLang) {
  const id = l === "id";
  return {
    tasks: (done: number, total: number) => (id ? `Tugas: ${done}/${total} selesai${total > 0 ? ` (${Math.round((done / total) * 100)}%)` : ""}.` : `Tasks: ${done}/${total} done${total > 0 ? ` (${Math.round((done / total) * 100)}%)` : ""}.`),
    workers: (n: number) => (id ? `Pekerja berjalan: ${n}` : `Running workers: ${n}`),
    noWorkers: id ? "Pekerja berjalan: tidak ada." : "Running workers: none.",
    more: (n: number) => (id ? `…dan ${n} lagi.` : `…and ${n} more.`),
    doing: (name: string, what: string | null) => (id ? (what ? `${name} sedang mengerjakan: ${what}` : `${name} sedang tidak mengerjakan giliran apa pun.`) : (what ? `${name} is working on: ${what}` : `${name} is not in a turn right now.`)),
    report: (title: string, when: string) => (id ? `Laporan node terakhir: ${title} (${when}).` : `Last node report: ${title} (${when}).`),
    queued: (n: number) => (id ? `Pesan Anda yang menunggu manager: ${n}.` : `Your messages waiting for the manager: ${n}.`),
    cta: id ? "Ingin jawaban manager? Tulis pertanyaan lengkap." : "Want the manager's answer? Write the full question.",
  };
}

/** Creates the fast lane over the host's live readers. */
export function createFastLane(d: FastLaneDeps): FastLane {
  let lastReport: { title: string; at: number } | null = null;
  /** Runs one reader; a failure is logged and gives undefined, so that line is left out. */
  const read = async <T>(what: string, fn: () => Promise<T> | T): Promise<T | undefined> => {
    try {
      return await fn();
    } catch (err) {
      d.log(`telegram: fast lane left out ${what}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    }
  };
  return {
    noteReports(_node, items) {
      const newest = items.reduce<OutboxItem | null>((a, b) => (!a || b.createdAt >= a.createdAt ? b : a), null);
      if (newest && (!lastReport || newest.createdAt >= lastReport.at)) lastReport = { title: newest.title, at: newest.createdAt };
    },
    async answer(text) {
      const target = d.target();
      if (!target || !isStatusQuestion(text)) return null;
      const l = pickLang(d.language ? d.language() : configuredLanguage(d.log), text);
      const w = words(l);
      const h = senderHeader({ machine: (d.machine ?? machineName)(), managerId: target }, d.log);
      const [digest, workers] = await Promise.all([read("the task counts", () => d.call("tasks.digest", {})), read("the workers", () => d.call("workers.list", { managerId: target }))]);
      const lines = [h.prefix, ...(h.identity ? [h.identity] : []), ""];
      if (digest) {
        const c = digest.counts;
        lines.push(w.tasks(c.done, c.done + c.backlog + c.todo + c.in_progress + c.review + c.blocked));
      }
      if (workers) {
        const running = workers.workers.filter((x: WorkerView) => x.status === "running");
        lines.push(running.length ? w.workers(running.length) : w.noWorkers);
        for (const x of running.slice(0, FASTLANE_WORKERS_MAX)) lines.push(`- ${x.type}: ${quote(x.description)}`);
        if (running.length > FASTLANE_WORKERS_MAX) lines.push(w.more(running.length - FASTLANE_WORKERS_MAX));
      }
      const doing = await read("what the manager is doing", () => d.doing(target));
      if (doing !== undefined) lines.push(w.doing(d.nameOf(target), doing && quote(doing)));
      if (lastReport) lines.push(w.report(quote(lastReport.title), age(l, d.now() - lastReport.at)));
      const queued = await read("the queued messages", () => d.queued());
      if (queued) lines.push(w.queued(queued));
      lines.push("", w.cta);
      return lines.join("\n");
    },
  };
}
