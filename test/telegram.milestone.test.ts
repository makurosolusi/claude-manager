import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { openNodesDb } from "../src/nodes/nodes.db.ts";
import { appendReport, type ReportInput } from "../src/nodes/nodes.outbox.ts";
import { joinRole } from "../src/nodes/nodes.role.ts";
import { formatParts } from "../src/telegram/telegram.format.ts";
import { MILESTONE_BATCH_MS, MILESTONE_DEDUPE_MS, MILESTONE_GAP_MS, ownerText, startMilestones } from "../src/telegram/telegram.milestone.ts";
import { useTempHome } from "./test.home.ts";

// Owner order 2026-12-16: milestone reports reach the owner's Telegram from the machine that wrote them, batched, deduped
// and rate-limited, with the state in nodes.db so a restart keeps it.

useTempHome();
const T0 = 1_800_000_000_000; // test-only clock
let db: Database;
let clock = T0;
let sent: { text: string; dedupe: string }[];
let configured: boolean;

beforeEach(() => {
  db = openNodesDb();
  joinRole("office", { id: "p1", name: "laptop" });
  clock = T0;
  sent = [];
  configured = true;
});

/** A fresh gate each time, as after a host restart: everything it knows comes from nodes.db. */
const tick = (at: number) => {
  clock = at;
  startMilestones({ sendable: () => configured, push: (text, dedupe) => (sent.push({ text, dedupe }), true), now: () => clock, log: () => undefined, openDb: () => openNodesDb(), nodeName: () => "office", pollMs: 0 }).tick();
};
const report = (over: Partial<ReportInput> & { kind: string }, at = T0) => appendReport(db, { title: "t", ...over }, at);
const html = (i: number) => formatParts(sent[i]!.text).map((p) => p.html).join("");

test("a milestone report sends one Telegram message once the batch window passed, and marks the report sent", () => {
  const item = report({ kind: "progress", milestone: true, title: "Browser v2 wave 4 installed", telegram: "Browser v2 wave 4 sudah terpasang di office.\nCoba: `Browser > New browser`." });
  tick(T0 + MILESTONE_BATCH_MS - 1);
  expect(sent).toEqual([]);
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toHaveLength(1);
  expect(html(0)).toBe("<b>office</b> · Browser v2 wave 4 sudah terpasang di office.\nCoba: <code>Browser &gt; New browser</code>.");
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
  report({ kind: "progress", title: "Closing card: done-debt", body: "| done | debt |\n|---|---|\n| x | 31 unpushed commits |" });
  report({ kind: "progress", title: "worker 3 finished its turn" });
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

test("without a configured owner channel nothing is sent and the manager sees no error", () => {
  configured = false;
  expect(() => report({ kind: "blocker", title: "stuck" })).not.toThrow();
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent).toEqual([]);
});

test("the owner text is masked, cut to 4 lines, and a link never hides its URL", () => {
  report({ kind: "done", title: "x", telegram: "Selesai, token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789\n[docs](https://evil.example/x)\nb\nc\nd" });
  tick(T0 + MILESTONE_BATCH_MS);
  expect(sent[0]!.text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  expect(html(0)).toContain("docs (https://evil.example/x)");
  expect(html(0)).not.toContain("<a ");
  expect(ownerText("t", "", "a\nb\nc\nd\ne").split("\n")).toEqual(["a", "b", "c", "d"]);
});
