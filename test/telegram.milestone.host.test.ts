import { afterEach, expect, test } from "bun:test";
import pkg from "../package.json" with { type: "json" };
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { PairedOwner } from "../src/telegram/telegram.contracts.ts";
import { startTelegram, type TelegramHost, type TelegramServices } from "../src/telegram/telegram.host.ts";
import { MILESTONE_BATCH_MS } from "../src/telegram/telegram.milestone.ts";
import type { OutItem, TgApi } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// The host wiring of milestone reports: a node whose host has a paired owner channel sends a report it wrote itself.

const OWNER: PairedOwner = { userId: 42, chatId: 42, name: "Owner", username: null, pairedAt: 1 }; // test-only
const FAKE_TOKEN = `123456789:${"A".repeat(35)}`; // test-only, not a real token
const POLL_MS = 20; // test-only

useTempHome();
let host: TelegramHost | undefined;
afterEach(() => host?.dispose());

function start(): OutItem[] {
  const pushed: OutItem[] = [];
  const services = (): TelegramServices => ({
    store: { get: () => null, set: () => undefined, offset: () => 0, setOffset: () => undefined,
      enqueue: () => 1, due: () => [], retry: () => undefined, finish: () => undefined, sent: () => null, size: () => 0, prune: () => undefined, close: () => undefined },
    pairing: { open: () => { throw new Error("not used"); }, offer: () => null, claim: () => null, candidate: () => null, confirm: () => OWNER, owner: () => OWNER, unpair: () => null, isOwner: () => true },
    callbacks: { issue: (a, t) => `${a}:${t}`, bind: () => undefined, redeem: () => null, peek: () => null },
    token: { state: () => "ok", read: async () => FAKE_TOKEN, set: async () => { throw new Error("not used"); }, remove: async () => false, markDead: () => undefined },
    outbox: { push: (i) => (pushed.push(i), true), start: () => undefined, stop: async () => undefined, size: () => pushed.length },
    poller: { start: () => undefined, stop: async () => undefined, lastPollAt: () => null, conflict: () => false },
  });
  const api: TgApi = { call: async <T,>() => ({ message_id: 1 }) as T };
  host = startTelegram({
    reg: { list: () => [], send: async () => undefined }, handlers: () => ({}), watching: () => false, log: () => undefined, osNotify: () => undefined,
    settings: () => TELEGRAM_DEFAULTS, services, apiFor: () => api, secrets: async () => [], dashboardKey: "dashboard-key-for-tests", milestonePollMs: POLL_MS,
  });
  return pushed;
}

test("on a node with a paired owner channel, a milestone report goes out as one Telegram message", async () => {
  joinRole("office", { id: "p1", name: "laptop" });
  const pushed = start();
  await host!.ready;
  await Bun.sleep(POLL_MS * 5); // the host polls: its channel is ready
  const db = openNodesDb();
  try {
    appendReport(db, { kind: "done", title: "Wave 4 merged", project: "/work/my-app", telegram: "Wave 4 sudah di-merge di office." }, Date.now() - MILESTONE_BATCH_MS);
  } finally {
    db.close();
  }
  await Bun.sleep(POLL_MS * 10);
  expect(pushed).toHaveLength(1);
  expect(pushed[0]).toMatchObject({ kind: "done", urgent: true, dedupe: expect.stringMatching(/^milestone:/) });
  expect(pushed[0]!.text).toContain(`**office · my-app**\n\`office · v${pkg.version}\`\nWave 4 sudah di-merge di office.`);
});
