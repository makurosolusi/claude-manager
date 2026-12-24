import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { nodesDir, openNodesDb } from "../src/nodes/nodes.db.ts";
import { ingest } from "../src/nodes/nodes.inbox.ts";
import { setCentral } from "../src/nodes/nodes.news.ts";
import { appendReport, readSince, type ReportInput } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { formatParts } from "../src/telegram/telegram.format.ts";
import { listNews } from "../src/host/central.news.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { wireNews } from "../src/telegram/telegram.gate.wiring.ts";
import { markChannelReady, MILESTONE_BATCH_MS, MILESTONE_CHANNEL_FRESH_MS, MILESTONE_DEDUPE_MS, MILESTONE_GAP_MS, MILESTONE_OFFER_MAX, ownerAlert, ownerText, startMilestones, type PushResult } from "../src/telegram/telegram.milestone.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// Owner order 2026-12-16: milestone reports reach the owner's Telegram from the machine that wrote them, batched, deduped
// and rate-limited, with the state in nodes.db so a restart keeps it.

useTempHome();
const T0 = 1_800_000_000_000; // test-only clock
let db: Database;
let clock = T0;
let sent: { text: string; dedupe: string }[];
let configured: boolean;
/** What the fake outbox answers next; "queued" records the message. */
let answers: PushResult[];
const logs: string[] = [];

beforeEach(() => {
  db = openNodesDb();
  joinRole("office", { id: "p1", name: "laptop" });
  clock = T0;
  sent = [];
  configured = true;
  answers = [];
});

/** A fresh gate each time, as after a host restart: everything it knows comes from nodes.db. */
const tick = (at: number, openDb: () => Database | null = () => openNodesDb()) => {
  clock = at;
  const push = (text: string, dedupe: string): PushResult => {
    const a = answers.shift() ?? "queued";
    if (a === "queued") sent.push({ text, dedupe });
    return a;
  };
  startMilestones({ sendable: () => configured, push, now: () => clock, log: (l) => void logs.push(l), openDb, nodeName: () => "office", pollMs: 0 }).tick();
};
/** A report at `at`; while the channel is configured its host has just polled (as it does every 15 s). */
const report = (over: Partial<ReportInput> & { kind: string }, at = T0) => {
  if (configured) markChannelReady(db, at);
  return appendReport(db, { title: "t", project: "/work/my-app", ...over }, at);
};
const queued = () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM tgMilestones").get()!.n;
const html = (i: number) => formatParts(sent[i]!.text).map((p) => p.html).join("");

test("a milestone report sends one Telegram message once the batch window passed, and marks the report sent", () => {
  const item = report({ kind: "progress", milestone: true, title: "Browser v2 wave 4 installed", telegram: "Browser v2 wave 4 sudah terpasang di office.\nCoba: `Browser > New browser`." });
  tick(T0 + MILESTONE_BATCH_MS - 1);
  expect(sent).toEqual([]);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  expect(html(0)).toStartWith("<b>office · my-app</b>\n<code>office · v");
  expect(html(0)).toEndWith("</code>\nBrowser v2 wave 4 sudah terpasang di office.\nCoba: <code>Browser &gt; New browser</code>.");
  expect(db.query<{ t: number | null }, [string]>("SELECT tgSentAt AS t FROM outbox WHERE id = ?").get(item.id)!.t).toBe(T0 + MILESTONE_BATCH_MS);
  tick(T0 + MILESTONE_BATCH_MS + MILESTONE_GAP_MS);
  expect(sent).toHaveLength(1); // the same report never goes twice
});

test("five reports within 60 s send one message", () => {
  for (let i = 0; i < 5; i++) report({ kind: i % 2 ? "done" : "blocker", title: `wave ${i} merged` }, T0 + i * 10_000);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("5 update:");
  for (let i = 0; i < 5; i++) expect(sent[0]!.text).toContain(`• wave ${i} merged`);
  tick(T0 + 10 * MILESTONE_GAP_MS);
  expect(sent).toHaveLength(1);
});

test("at most one message per gap: a later milestone waits for it", () => {
  report({ kind: "done", title: "first" });
  tick(T0 + MILESTONE_BATCH_MS);
  report({ kind: "done", title: "second" }, T0 + MILESTONE_BATCH_MS);
  tick(T0 + 2 * MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  tick(T0 + MILESTONE_BATCH_MS + MILESTONE_GAP_MS);
  expect(sent.map((s) => s.text)).toEqual([expect.stringContaining("first"), expect.stringContaining("second")]);
});

test("a closing card, a plain progress line and an approval send nothing", () => {
  report({ kind: "progress", title: "Closing card: done-debt", managerId: "m1", body: "| done | debt |\n|---|---|\n| x | 31 unpushed commits |" });
  report({ kind: "progress", title: "worker 3 finished its turn", managerId: "m2" });
  report({ kind: "approval", title: "may I push?" });
  tick(T0 + MILESTONE_GAP_MS);
  expect(sent).toEqual([]);
});

test("a repeated report sends nothing, within 6 hours", () => {
  report({ kind: "done", title: "Order finished" });
  tick(T0 + MILESTONE_BATCH_MS);
  report({ kind: "done", title: "Order finished" }, T0 + MILESTONE_GAP_MS);
  tick(T0 + MILESTONE_GAP_MS + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  report({ kind: "done", title: "Order finished" }, T0 + MILESTONE_DEDUPE_MS + MILESTONE_BATCH_MS);
  tick(T0 + MILESTONE_DEDUPE_MS + 2 * MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(2); // past the window it is news again
});

test("an ask \"ready to deploy\" sends one message with the steps", () => {
  report({ kind: "ask", title: "Ready to deploy v1.4 to stg", body: "## Steps\n1. `claude-manager update`\n2. Open Settings > Telegram\n| a | b |\n3. confirm\n4. extra line" });
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("Ready to deploy v1.4 to stg\nSteps\n1. `claude-manager update`\n2. Open Settings > Telegram");
  expect(sent[0]!.text).not.toContain("| a | b |");
  expect(sent[0]!.text).not.toContain("3. confirm"); // 4 lines at most
});

test("a never-paired node queues nothing, sends nothing, and the manager sees no error", () => {
  configured = false;
  expect(() => report({ kind: "blocker", title: "stuck" })).not.toThrow();
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toEqual([]);
  expect(queued()).toBe(0);
});

test("more than 5 reports: 5 in the first message with a +N line, the rest after the gap", () => {
  for (let i = 0; i < 7; i++) report({ kind: "done", title: `order ${i} finished` }, T0 + i);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("5 update:");
  expect(sent[0]!.text).toContain("+2 update lagi menyusul");
  expect(sent[0]!.text).not.toContain("order 5 finished");
  tick(T0 + MILESTONE_BATCH_MS + MILESTONE_GAP_MS);
  expect(sent).toHaveLength(2);
  expect(sent[1]!.text).toContain("2 update:");
  expect(sent[1]!.text).toContain("order 6 finished");
});

test("a long batch stays under the Telegram limit", () => {
  const long = (i: number) => Array.from({ length: 4 }, (_, l) => `${i}.${l} ${"x".repeat(250)}`).join("\n");
  for (let i = 0; i < 5; i++) report({ kind: "done", title: "t", telegram: long(i) }, T0 + i);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent[0]!.text.length).toBeLessThan(4096);
});

test("a refused push is retried at the next poll, once, with no gap started", () => {
  report({ kind: "done", title: "wave 1 merged" });
  answers = ["refused"];
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toEqual([]);
  tick(T0 + MILESTONE_BATCH_MS + 15_000);
  expect(sent).toHaveLength(1);
  tick(T0 + MILESTONE_BATCH_MS + MILESTONE_GAP_MS + 15_000);
  expect(sent).toHaveLength(1);
});

test("a lost mark: the next poll finds the batch already in the outbox, marks it sent, and later milestones still go", () => {
  report({ kind: "done", title: "wave 1 merged" });
  let calls = 0;
  const failing = () => { // the mark after a successful push fails once (database locked), as a crash would
    const d = openNodesDb();
    if (++calls === 1) d.run("CREATE TEMP TRIGGER fail_mark BEFORE UPDATE ON tgMilestones BEGIN SELECT RAISE(ABORT, 'database is locked'); END");
    return d;
  };
  tick(T0 + MILESTONE_BATCH_MS, failing);
  expect(sent).toHaveLength(1);
  expect(logs.at(-1)).toContain("database is locked");
  expect(db.query<{ s: string }, []>("SELECT state AS s FROM tgMilestones").get()!.s).toBe("pending");
  answers = ["duplicate"]; // the outbox already has this dedupe key
  tick(T0 + MILESTONE_BATCH_MS + 15_000);
  expect(sent).toHaveLength(1);
  expect(db.query<{ s: string }, []>("SELECT state AS s FROM tgMilestones").get()!.s).toBe("sent");
  report({ kind: "done", title: "wave 2 merged" }, T0 + 2 * MILESTONE_BATCH_MS);
  tick(T0 + 3 * MILESTONE_BATCH_MS + MILESTONE_GAP_MS);
  expect(sent.map((s) => s.dedupe)).toHaveLength(2);
  expect(sent[1]!.dedupe).not.toBe(sent[0]!.dedupe);
});

test("a row the offline fallback already sent is not sent again", () => {
  const item = report({ kind: "blocker", title: "disk full" });
  db.run("UPDATE outbox SET tgSentAt = ? WHERE id = ?", [T0 + 1, item.id]);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toEqual([]);
});

test("a report the node sends itself reaches the laptop flagged and is not relayed; an unflagged one still is", () => {
  const relay = () => {
    const env = readSince(db, { since: 0, limit: 100 }, clock);
    const laptop = openNodesDb(join(nodesDir(), "laptop.db"));
    try {
      laptop.run("INSERT OR REPLACE INTO nodes (name, alias, addedAt) VALUES ('office', 'office', 1)"); // a fresh cursor each pull
      const pushed: OutItem[] = [];
      createNotifier({ push: (i) => (pushed.push(i), true), issue: () => "nonce", settings: () => TELEGRAM_DEFAULTS, afk: () => false, watching: () => false, nameOf: (id) => id, inQuiet: () => false, now: () => clock })
        .onNodeReports("office", ingest(laptop, "office", env, clock).items);
      return { items: env.items, texts: pushed.map((p) => p.text) };
    } finally {
      laptop.run("DELETE FROM inbox");
      laptop.close();
    }
  };
  configured = false;
  report({ kind: "blocker", title: "no paired owner here" }); // not queued: unflagged
  const before = relay();
  expect(before.items[0]!.tg).toBeUndefined();
  expect(before.texts).toEqual([expect.stringContaining("no paired owner here")]);
  configured = true;
  report({ kind: "done", title: "wave 4 installed" }, T0 + 1); // queued for this node's own Telegram
  const after = relay();
  expect(after.items.map((i) => i.tg)).toEqual([undefined, "node"]);
  expect(after.texts).toEqual([expect.stringContaining("no paired owner here")]); // only the unflagged one
  tick(T0 + 1 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  configured = false;
  clock += MILESTONE_CHANNEL_FRESH_MS; // the channel went quiet afterwards: the row stays flagged and sent
  expect(relay().items.map((i) => i.tg)).toEqual([undefined, "node"]);
});

test("the owner text is masked, cut to 4 lines, and a link never hides its URL", () => {
  report({ kind: "done", title: "x", telegram: "Selesai, token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n[docs](https://evil.example/x)\nb\nc\nd" });
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent[0]!.text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(html(0)).toContain("docs (https://evil.example/x)");
  expect(html(0)).not.toContain("<a ");
  expect(ownerText("t", "", "a\nb\nc\nd\ne").split("\n")).toEqual(["a", "b", "c", "d"]);
});

test("a host alert is one Telegram message off a node, none on a node (its report is the alert), none without a paired channel", () => {
  const pushed: { text: string; dedupe: string }[] = [];
  const push = (text: string, dedupe: string): PushResult => (pushed.push({ text, dedupe }), "queued");
  const deps = (o: { node: boolean; sendable?: boolean }) => ({ sendable: () => o.sendable ?? true, push, now: () => T0, isNode: () => o.node });
  expect(ownerAlert(deps({ node: true }), "Koneksi Claude kembali normal.", "Manager lanjut.")).toBe("node");
  expect(ownerAlert(deps({ node: false, sendable: false }), "Koneksi Claude kembali normal.", "Manager lanjut.")).toBe("off");
  expect(pushed).toEqual([]);
  expect(ownerAlert(deps({ node: false }), "Koneksi Claude kembali normal.", "Manager lanjut.")).toBe("queued");
  expect(pushed).toHaveLength(1);
  expect(pushed[0]!.text).toContain("Koneksi Claude kembali normal.");
  expect(pushed[0]!.dedupe).toStartWith("conn:");
});

/** One poll through the wired gate (#508); returns what reached the outbox. */
function polled(managers: ManagerRecord[], at: number, refuse: (i: OutItem) => boolean = () => false): OutItem[] {
  clock = at;
  const out: OutItem[] = [];
  const news = wireNews({
    push: (i) => !refuse(i) && (out.push(i), true), sent: () => false, managers: () => managers, follow: { awaits: () => false, sent: () => undefined },
    redact: (s) => s, linked: () => true, quiet: () => false, nameOf: (id) => id, lang: () => "en", now: () => clock, log: (l) => void logs.push(l),
  });
  const central = managers.some((m) => m.central);
  startMilestones({ sendable: () => true, push: news.queue, hasCentral: () => central, now: () => clock, log: (l) => void logs.push(l), openDb: () => openNodesDb(), nodeName: () => "office", pollMs: 0 }).tick();
  news.close();
  return out;
}
const CENTRAL = { id: "c", cwd: "/w/central", central: true } as ManagerRecord;
const stored = () => {
  const tasks = openTasksDb();
  try {
    return listNews(tasks, clock, "all").map((r) => ({ state: r.state, text: r.text }));
  } finally {
    tasks.close();
  }
};

test("no Central: a batch goes out after its wait as one message and nothing is kept as news", () => {
  for (const title of ["one done", "two done"]) report({ kind: "done", title });
  expect(polled([], T0)).toEqual([]);
  const out = polled([], T0 + MILESTONE_BATCH_MS);
  expect(out).toHaveLength(1);
  expect(out[0]!.text).toContain("2 update:");
  expect(stored()).toEqual([]);
});

test("with a Central a host alert goes out at once past older news; each report is news of its own", () => {
  report({ kind: "done", title: "wave 3 merged" });
  report({ kind: "done", title: "wave 4 merged" });
  report({ kind: "alert", title: "manager alert", managerId: "pm" });
  report({ kind: "blocker", title: "manager blocked", managerId: "pm" });
  report({ kind: "alert", title: "Disk is full", project: "host" });
  report({ kind: "alert", title: "All connections are out", project: "connections" });
  const out = polled([CENTRAL], T0);
  expect(out.map((i) => i.why)).toEqual(["emergency", "emergency"]);
  expect(out[0]!.text).toContain("Disk is full");
  expect(out[1]!.text).toContain("All connections are out");
  const heads = (state: string) => stored().filter((r) => r.state === state).map((r) => r.text.split("\n", 1)[0]).sort();
  expect(heads("waiting")).toEqual(["manager alert", "manager blocked", "wave 3 merged", "wave 4 merged"]);
  expect(heads("direct")).toEqual(["All connections are out", "Disk is full"]);
  expect(polled([CENTRAL], T0 + 1)).toEqual([]);
});

test("with a Central above, each report is handed over once and marked sent here; an ask still goes from here", () => {
  setCentral(db, "p1", true);
  report({ kind: "done", title: "wave 3 merged", managerId: "pm" });
  report({ kind: "ask", title: "may I" });
  const news = wireNews({
    push: (i) => (sent.push({ text: i.text, dedupe: i.dedupe! }), true), sent: () => false, managers: () => [], follow: { awaits: () => false, sent: () => undefined },
    redact: (s) => s, linked: () => true, quiet: () => false, nameOf: (id) => id, lang: () => "en", now: () => clock, log: (l) => void logs.push(l),
  });
  const poll = () => startMilestones({ sendable: () => true, push: news.queue, hasCentral: news.relays, now: () => clock, log: (l) => void logs.push(l), openDb: () => openNodesDb(), nodeName: () => "office", pollMs: 0 }).tick();
  poll();
  poll();
  news.close();
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toContain("may I");
  const items = readSince(db, { since: 0, limit: 100, reader: "p1" }).items;
  expect(items.filter((i) => i.tg === "central").map((i) => i.title)).toEqual(["wave 3 merged"]);
  expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM outbox WHERE title = 'wave 3 merged' AND kind = 'done' AND tgSentAt IS NOT NULL").get()!.n).toBe(1);
});

test(`with a Central one poll offers at most ${MILESTONE_OFFER_MAX}, asks first, and a refused one holds nothing up`, () => {
  for (let i = 0; i < MILESTONE_OFFER_MAX; i++) report({ kind: "done", title: `step ${i}` });
  report({ kind: "ask", title: "may I" });
  report({ kind: "alert", title: "Disk is full", project: "host" });
  const out = polled([CENTRAL], T0, (i) => i.why === "ask");
  expect(out.map((i) => i.why)).toEqual(["emergency"]);
  expect(stored()).toHaveLength(MILESTONE_OFFER_MAX - 1); // the refused ask has no row
  expect(polled([CENTRAL], T0 + 1).map((i) => i.why)).toEqual(["ask"]);
  expect(stored()).toHaveLength(MILESTONE_OFFER_MAX + 2);
});
