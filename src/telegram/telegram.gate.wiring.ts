import type { Database } from "bun:sqlite";
import { centralOf } from "../host/central.rules.ts";
import { machineName } from "../host/manager.label.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { openNodesDb } from "../nodes/nodes.db.ts";
import { centralAbove, handOver, markNewsSent, overdueNews } from "../nodes/nodes.news.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { openTasksDb } from "../tasks/tasks.db.ts";
import { BUNDLE_GAP_MS, BUNDLE_LINES, bundleText, createBundler } from "./telegram.bundle.ts";
import type { QueuedItem } from "./telegram.contracts.ts";
import type { TelegramFollow } from "./telegram.follow.ts";
import { APP_NAME, createGate, newsStore, type NewsStore, type TelegramGate } from "./telegram.gate.ts";
import type { OwnerLang } from "./telegram.lang.ts";
import type { PushResult } from "./telegram.milestone.ts";
import { senderPrefix, senderProject } from "./telegram.sender.ts";
import { APP_SENDER, type Clock, type OutItem } from "./telegram.types.ts";

// #508 The gate and the news bundle as the host runs them: the store is tasks.db, opened on first use. While it cannot be
// opened the gate logs it and sends directly (telegram.gate.ts). On a node whose principal's Central speaks, news goes to
// nodes.db instead (nodes.news.ts) and comes back here only when the principal did not take it in BUNDLE_GAP_MS.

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
  /** A principal's Central speaks for this node, so its news is handed over. Never throws. */
  relays(): boolean;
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
  let nodes: Database | undefined;
  const nodesDb = () => (nodes ??= openNodesDb());
  const relayOn = () => !!readRole() && d.linked() && centralAbove(nodesDb());
  const relay = { on: relayOn, add: (n: Parameters<typeof handOver>[1]) => handOver(nodesDb(), n, d.now()) };
  const gate = createGate({ push: d.push, sent: d.sent, now: d.now, managers: d.managers, follow: d.follow, store, relay, redact: d.redact, log: d.log });

  /** Sent, but the mark failed: marked on a later tick, never sent again meanwhile. */
  let unmarked: number[] = [];
  const mark = (rowids: number[]) => {
    unmarked = rowids;
    markNewsSent(nodesDb(), rowids, d.now());
    unmarked = [];
  };
  /** Handed-over news the principal did not take in time goes out from here, BUNDLE_LINES to a message. */
  function sendOverdue(): void {
    try {
      // Rows still waiting go out after the last principal was removed; a machine that never was a node opens no nodes.db.
      if (!readRole() && !nodes) return;
      if (unmarked.length) return mark(unmarked);
      if (d.quiet() || !d.linked()) return;
      const due = overdueNews(nodesDb(), d.now(), BUNDLE_GAP_MS);
      for (let i = 0; i < due.length; i += BUNDLE_LINES) {
        const part = due.slice(i, i + BUNDLE_LINES);
        const rows = part.map((r) => {
          const project = (r.project && senderProject({ cwd: r.project })) || APP_NAME;
          return { projectKey: r.project ?? APP_SENDER, project, managerId: r.managerId ?? APP_SENDER, text: r.title };
        });
        const header = senderPrefix({ machine: machineName(), project: APP_NAME }, d.log);
        const r = gate.offer({ kind: "summary", urgent: false, why: "order", managerId: APP_SENDER, dedupe: `nodenews:${part.at(-1)!.id}`, text: `${header}\n${bundleText(rows, d.nameOf, d.lang())}` });
        if (r !== "queued" && r !== "duplicate") return;
        mark(part.map((p) => p.rowid));
      }
    } catch (err) {
      d.log(`telegram: the news the principal did not take was not sent, trying again: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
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
    relays: () => {
      try {
        return relayOn();
      } catch (err) {
        d.log(`telegram: the Central above could not be looked up, sending from here: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    tick: () => {
      bundler.tick();
      sendOverdue();
    },
    close: () => {
      db?.close();
      nodes?.close();
    },
  };
}
