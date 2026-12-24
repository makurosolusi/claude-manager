import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { addNews, giveUpNews, lastBundleAt, markNews, ownerAsked, waitingNews, type NewNews } from "../host/central.news.ts";
import { centralOf } from "../host/central.rules.ts";
import type { CentralNews, CentralNewsReason, CentralNewsState } from "../host/host.types.ts";
import { machineName } from "../host/manager.label.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import type { QueuedItem } from "./telegram.contracts.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import type { PushResult } from "./telegram.milestone.ts";
import { senderPrefix, senderProject } from "./telegram.sender.ts";
import { MD_MARK } from "./telegram.text.ts";
import { APP_SENDER, ROUTER_SENDER, type OutItem } from "./telegram.types.ts";

// #508 The one gate in front of the outbox (docs/plans/telegram-one-voice.md): with a Central, only his decisions,
// emergencies and answers to him go straight to Telegram; other news is kept for the bundle (telegram.bundle.ts). With no
// Central everything passes untouched. A store failure sends directly: a message is never lost.

/** How the app names itself on a direct message no manager sent. */
export const APP_NAME = "claude-manager";

export interface NewsStore {
  add(n: NewNews): number | null;
  asked(managerId: string, now: number): boolean;
  waiting(): CentralNews[];
  mark(ids: readonly number[], to: { state: CentralNewsState; reason?: CentralNewsReason | null; at: number }): void;
  lastBundleAt(): number | null;
  giveUp(dedupe: string, reason: "failed" | "settled"): void;
}

/** The news store over tasks.db. */
export const newsStore = (db: Database): NewsStore => ({
  add: (n) => addNews(db, n),
  asked: (managerId, now) => ownerAsked(db, managerId, now),
  waiting: () => waitingNews(db),
  mark: (ids, to) => markNews(db, ids, to),
  lastBundleAt: () => lastBundleAt(db),
  giveUp: (dedupe, reason) => giveUpNews(db, dedupe, reason),
});

export type GateManager = Pick<ManagerRecord, "id" | "central" | "projectKey" | "cwd">;

export interface GateDeps {
  /** The outbox. */
  push: (item: QueuedItem) => boolean;
  /** This dedupe key already reached the chat: a refused push is then a duplicate. */
  sent?: (dedupe: string) => boolean;
  now: () => number;
  /** The host's managers: whether a Central exists, and who sent the item. */
  managers: () => readonly GateManager[];
  follow: Pick<TelegramFollow, "awaits" | "sent">;
  store: Pick<NewsStore, "add" | "asked" | "giveUp">;
  /** Masks vault values before a text is stored (the store masks known shapes itself). */
  redact?: (text: string) => string;
  machine?: () => string;
  log: (line: string) => void;
}

export interface TelegramGate {
  /**
   * Decides, and records what is kept; photos call it before they upload. "direct": send `item`, which names its sender,
   * then call `sent`, so a failed upload is never recorded as sent.
   */
  route(item: OutItem): { via: "direct"; item: OutItem; sent?: () => void } | { via: "central" };
  /** `route` plus the outbox; a direct item is recorded only once the outbox took it, so a retry is decided the same way. */
  offer(item: OutItem): PushResult | "central";
  /** `offer` as the outbox's answer: true when queued or kept for Central. */
  push(item: OutItem): boolean;
  /** `item` would be kept, not sent now (nothing is recorded): the notifier does not hold it for its own digest. */
  keeps(item: OutItem): boolean;
  /** The outbox gave a queued message up, so its news row no longer says it was sent. Never throws. */
  giveUp(dedupe: string | undefined, reason: "failed" | "settled"): void;
}

interface Verdict {
  state: CentralNewsState;
  /** Null: Central's own message, never recorded. */
  reason: CentralNewsReason | null;
  from?: GateManager;
  /** Passed because he waits on this manager: counts as its exchange. */
  awaited?: boolean;
}

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const unmarked = (text: string) => (text.startsWith(MD_MARK) ? text.slice(MD_MARK.length) : text);

export function createGate(d: GateDeps): TelegramGate {
  const machine = d.machine ?? machineName;

  /** Null: passes untouched (no Central, or the router's own echo). */
  function decide(item: OutItem): Verdict | null {
    const list = d.managers();
    const central = centralOf(list);
    if (!central || item.managerId === ROUTER_SENDER) return null;
    const from = list.find((m) => m.id === item.managerId);
    if (from && from.id === central.id) return { state: "direct", reason: null, from };
    if (item.held) return { state: "held", reason: item.held, from };
    if (item.why) return { state: "direct", reason: item.why, from };
    if (from && d.follow.awaits(from.id)) return { state: "direct", reason: "answer", from, awaited: true };
    if (from && d.store.asked(from.id, d.now())) return { state: "direct", reason: "order", from };
    return { state: "waiting", reason: "waiting", from };
  }

  /** `decide`, where a failed lookup sends the item as it is. */
  function verdictOf(item: OutItem): Verdict | null {
    try {
      return decide(item);
    } catch (err) {
      d.log(`telegram gate: ${item.kind} message of ${item.managerId ?? "the app"} not judged, sent directly: ${msg(err)}`);
      return null;
    }
  }

  /** The sender's "machine · project", and the text with that line in front when it does not name one. */
  function named(item: OutItem, from: GateManager | undefined): OutItem {
    const prefix = item.project ?? senderPrefix({ machine: machine(), ...(from ? { cwd: from.cwd } : { project: APP_NAME }) }, d.log);
    const body = unmarked(item.text);
    const mine = item.project ?? `${prefix.split(" · ")[0]} · `;
    if (body.split("\n", 1)[0]!.includes(mine)) return item;
    return { ...item, text: `${item.text.startsWith(MD_MARK) ? MD_MARK : ""}${prefix}\n${body}` };
  }

  /** The item's words without its sender header: the row names the sender itself. */
  function words(item: OutItem): string {
    const lines = unmarked(item.text).split("\n");
    const head = lines[0]!;
    const header = head.includes(item.project ?? `${machine()} · `);
    if (header && lines.length > 1) {
      lines.shift();
      if (lines.length > 1 && lines[0]!.startsWith("`")) lines.shift();
      if (head.includes("unverified")) lines[0] = `[unverified] ${lines[0]}`;
    }
    const text = lines.join("\n");
    return d.redact?.(text) ?? text;
  }

  function record(item: QueuedItem, v: Verdict): void {
    d.store.add({
      at: d.now(),
      projectKey: v.from?.projectKey ?? item.project ?? APP_SENDER,
      project: v.from ? senderProject({ cwd: v.from.cwd }) : item.project ?? APP_NAME,
      managerId: item.managerId ?? APP_SENDER,
      kind: item.kind, text: words(item), state: v.state, reason: v.reason, dedupe: item.dedupe ?? item.newsKey ?? null,
    });
  }

  /** A direct item that went out: Central's copy, and the exchange of a manager he waits on. Never fails the send. */
  function recordDirect(item: QueuedItem, v: Verdict): void {
    if (!v.reason) return;
    try {
      record(item, v);
      if (v.awaited && v.from) {
        const text = words(item);
        d.follow.sent(v.from.id, [text], text);
      }
    } catch (err) {
      d.log(`telegram gate: the ${item.kind} message of ${item.managerId ?? "the app"} was sent but not recorded: ${msg(err)}`);
    }
  }

  /** Keeps a news item; false when the store failed and it must go out now. */
  function keep(item: OutItem, v: Verdict): boolean {
    try {
      record(item, v);
      return true;
    } catch (err) {
      d.log(`telegram gate: ${item.kind} news of ${item.managerId ?? "the app"} not stored, ${item.held === "off" ? "dropped as its kind is off" : "sent directly"}: ${msg(err)}`);
      return false;
    }
  }

  function offer(item: OutItem): PushResult | "central" {
    const v = verdictOf(item);
    if (v && v.state !== "direct") {
      if (keep(item, v)) return "central";
      if (item.held === "off") return "refused"; // he switched this kind off: a store failure must not send it
    }
    const out = v ? named(item, v.from) : item;
    const key = v?.state === "direct" && v.reason && !item.dedupe ? { newsKey: `news:${randomUUID()}` } : {};
    if (!d.push({ ...out, ...key })) return item.dedupe && d.sent?.(item.dedupe) ? "duplicate" : "refused";
    if (v?.state === "direct") recordDirect({ ...item, ...key }, v);
    return "queued";
  }

  return {
    route(item) {
      const v = verdictOf(item);
      if (!v) return { via: "direct", item };
      if (v.state !== "direct" && keep(item, v)) return { via: "central" };
      return { via: "direct", item: named(item, v.from), ...(v.state === "direct" ? { sent: () => recordDirect(item, v) } : {}) };
    },
    offer,
    push(item) {
      const r = offer(item);
      return r === "queued" || r === "central";
    },
    keeps(item) {
      const v = verdictOf(item);
      return !!v && v.state !== "direct";
    },
    giveUp(dedupe, reason) {
      if (!dedupe) return;
      try {
        d.store.giveUp(dedupe, reason);
      } catch (err) {
        d.log(`telegram gate: the news of ${dedupe} was not marked ${reason}: ${msg(err)}`);
      }
    },
  };
}
