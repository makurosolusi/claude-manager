import type { Database } from "bun:sqlite";
import { centralOf } from "../host/central.rules.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { openTasksDb } from "../tasks/tasks.db.ts";
import { createBundler } from "./telegram.bundle.ts";
import type { QueuedItem } from "./telegram.contracts.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import { createGate, newsStore, type NewsStore, type TelegramGate } from "./telegram.gate.ts";
import type { OwnerLang } from "./telegram.lang.ts";
import type { PushResult } from "./telegram.milestone.ts";
import type { Clock, OutItem } from "./telegram.types.ts";

// #508 The gate and the news bundle as the host runs them: the store is tasks.db, opened on first use. While it cannot be
// opened the gate logs it and sends directly (telegram.gate.ts).

export interface NewsWiringDeps {
  /** The outbox. */
  push: (item: QueuedItem) => boolean;
  sent: (dedupe: string) => boolean;
  managers: () => readonly ManagerRecord[];
  follow: Pick<TelegramFollow, "awaits" | "sent">;
  redact: (text: string) => string;
  linked: () => boolean;
  /** Quiet hours or sleep mode. */
  quiet: () => boolean;
  nameOf: (managerId: string) => string;
  lang: () => OwnerLang;
  now: Clock;
  log: (line: string) => void;
}

export interface NewsWiring extends TelegramGate {
  /** A short text of the app or a manager (`telegram send`, milestones, alerts, job texts). */
  text(text: string, dedupe: string, managerId?: string, why?: OutItem["why"]): PushResult | "central";
  /** `text`, where "kept for Central" counts as queued. */
  queue(text: string, dedupe: string, managerId?: string, why?: OutItem["why"]): PushResult;
  /** Sends the waiting news when it is due. */
  tick(): void;
  close(): void;
}

export function wireNews(d: NewsWiringDeps): NewsWiring {
  let db: Database | undefined;
  const open = () => newsStore((db ??= openTasksDb()));
  const store: NewsStore = {
    add: (n) => open().add(n),
    asked: (id, now) => open().asked(id, now),
    waiting: () => open().waiting(),
    mark: (ids, to) => open().mark(ids, to),
    lastBundleAt: () => open().lastBundleAt(),
    giveUp: (dedupe, reason) => open().giveUp(dedupe, reason),
  };
  const gate = createGate({ push: d.push, sent: d.sent, now: d.now, managers: d.managers, follow: d.follow, store, redact: d.redact, log: d.log });
  const bundler = createBundler({
    store, offer: gate.offer, linked: d.linked, quiet: d.quiet, now: d.now, nameOf: d.nameOf, log: d.log,
    lang: d.lang, central: () => centralOf(d.managers())?.id ?? null,
  });
  const text: NewsWiring["text"] = (body, dedupe, managerId, why) => gate.offer({ kind: "done", text: body, urgent: true, dedupe, ...(managerId ? { managerId } : {}), ...(why ? { why } : {}) });
  return {
    ...gate,
    text,
    queue: (body, dedupe, managerId, why) => {
      const r = text(body, dedupe, managerId, why);
      return r === "central" ? "queued" : r;
    },
    tick: () => bundler.tick(),
    close: () => db?.close(),
  };
}
