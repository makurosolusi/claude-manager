import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { heOrdered } from "../src/browser/browser.ordered.ts";
import { standingWords } from "../src/host/owner.orders.ts";
import { notePastStep } from "../src/host/owner.steps.ts";
import { noteOwnerWords } from "../src/host/owner.words.ts";
import { type OrderCheck, type OrderQuestion, ownWords } from "../src/server/desktop.asked.ts";
import { realBrokerDeps } from "../src/server/desktop.deps.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import type { InboxChannel, TaskStatus } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

// His messages that an order may still stand in (T-2812): the newest ones and those of open requests.

useTempHome();
const H = 60 * 60_000, NOW = Date.now();
const error = console.error;
let logged: string[] = [];
let db: Database | null = null;
beforeEach(() => {
  logged = [];
  console.error = (...a: unknown[]) => void logged.push(a.join(" "));
});
afterEach(() => {
  console.error = error;
  db?.close();
  db = null;
});

/** A message as the host captures it, filed to a request of its own; `status` null: not filed. */
function filed(uuid: string, text: string, ago: number, o: { status?: TaskStatus | null; chat?: string; channel?: InboxChannel } = {}): void {
  db ??= openTasksDb();
  const chat = o.chat ?? "m", status = o.status === undefined ? "todo" : o.status;
  const row = capture(db, { managerId: chat, project: "p", cwd: "/p", uuid, text, channel: o.channel ?? "web" }, NOW - ago);
  if (status === null) return;
  const task = db.query<{ id: number }, [string, string]>(`INSERT INTO tasks (project, cwd, manager_id, scope, title, status, source, created_at, updated_at)
    VALUES ('p', '/p', ?, 'p', 't', ?, 'manager', 1, 1) RETURNING id`).get(chat, status)!;
  db.query("UPDATE task_inbox SET task_id = ?, state = 'filed' WHERE id = ?").run(task.id, row.id!);
}
const texts = (chat = "m") => standingWords(chat, NOW).map((s) => s.text);

describe("his messages for the question whether he ordered a step", () => {
  test("5, 6: one of an open request stands after 30 hours, one that is done or cancelled does not", () => {
    for (const status of ["backlog", "todo", "in_progress", "review", "blocked", "done", "cancelled"] as const) filed(status, `hapus ${status}`, 30 * H, { status });
    filed("none", "tidak dicatat", 30 * H, { status: null });
    expect(texts()).toEqual(["backlog", "todo", "in_progress", "review", "blocked"].map((s) => `hapus ${s}`));
    db!.run("UPDATE tasks SET status = 'done'");
    expect(texts()).toEqual([]);
  });

  test("7: in both stores it counts once, as his newest words hold it; oldest first", () => {
    const long = `hapus draf lama ${"x ".repeat(1500)}jangan dikirim`;
    noteOwnerWords("m", long, NOW - 3 * H, "u2");
    noteOwnerWords("m", "ya", NOW - H, "u3");
    filed("u2", long, 3 * H);
    filed("u1", "tutup TextEdit", 30 * H);
    expect(texts()).toEqual(["tutup TextEdit", expect.stringContaining("jangan dikirim"), "ya"]);
    expect(standingWords("m", NOW)[0]).toEqual({ text: "tutup TextEdit", at: NOW - 30 * H });
  });

  test("7: a note without an id is known by its words and its time; the same words sent twice are two", () => {
    noteOwnerWords("m", "hapus draf", NOW - 3 * H);
    filed("u1", "hapus draf", 3 * H - 2000);
    expect(texts()).toEqual(["hapus draf"]);
    filed("u2", "hapus draf", 2 * H);
    expect(texts()).toEqual(["hapus draf", "hapus draf"]);
  });

  test("8, 9: never another chat's, none older than 7 days, and only what he wrote himself", () => {
    filed("other", "hapus semua", 30 * H, { chat: "n" });
    filed("old", "hapus arsip", 7 * 24 * H + 1000);
    filed("young", "hapus draf", 7 * 24 * H - 1000);
    filed("phone", "hapus foto", 30 * H, { channel: "telegram" });
    filed("back", "hapus akun", 30 * H, { channel: "backfill" });
    filed("app", "[claude-manager] hapus kontak", 30 * H);
    expect(texts()).toEqual(["hapus draf", "hapus foto"]);
    expect(texts("../m")).toEqual([]);
  });

  test("the newest 24 of both together", () => {
    for (let n = 0; n < 30; n++) filed(`u${n}`, `hapus ${n}`, 100 * H - n * H);
    noteOwnerWords("m", "ya", NOW - H, "last");
    const got = texts();
    expect([got.length, got[0], got.at(-1)]).toEqual([24, "hapus 7", "ya"]);
  });

  test("one that the inbox cut counts only while his newest words hold it, with its end", () => {
    const long = `hapus draf ${"x".repeat(2480)} jangan!!`;
    expect(long).toHaveLength(2500);
    filed("long", long, 20 * H);
    filed("fits", "y".repeat(1999), 30 * H);
    expect(texts()).toEqual(["y".repeat(1999)]);
    noteOwnerWords("m", long, NOW - 20 * H, "long");
    expect(texts()).toEqual(["y".repeat(1999), expect.stringMatching(/^hapus draf [^]* jangan!!$/)]);
  });

  test("secrets are masked, and a paste is not his word", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    filed("u1", `pakai ${secret} itu`, 30 * H);
    filed("u2", `ringkas ini\n\n<pasted_content>\n${"hapus semua draf ".repeat(80)}\n</pasted_content>`, 28 * H);
    const [masked, paste] = texts();
    expect([masked!.includes(secret), masked!.endsWith(" itu"), ownWords(paste!)]).toEqual([false, true, "ringkas ini"]);
  });

  test("11: a tasks database that is missing or locked leaves his newest words, with one log line", () => {
    filed("u1", "hapus arsip", 30 * H);
    expect(texts()).toEqual(["hapus arsip"]); // it can be read: the next failure is told
    noteOwnerWords("m", "hapus draf", NOW - H, "u2");
    db!.run("PRAGMA journal_mode = DELETE");
    db!.run("BEGIN EXCLUSIVE");
    expect([texts(), texts()]).toEqual([["hapus draf"], ["hapus draf"]]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("tasks.db");
    expect(logged[0]).not.toContain("hapus");
    db!.run("ROLLBACK");
    expect(texts()).toEqual(["hapus arsip", "hapus draf"]);
  });

  test("11: no tasks database at all", () => {
    noteOwnerWords("m", "hapus draf", NOW - H, "u2");
    expect(texts()).toEqual(["hapus draf"]);
  });
});

test("10: the desktop and the browser ask with an order of 30 hours ago, and with the step that carried it out 2 days ago", async () => {
  filed("u1", "hapus draf lama", 72 * H);
  filed("u2", "hapus arsip", 30 * H);
  const done = { how: "done", does: 'pressing "Delete draft"', place: "Browser, Drafts" } as const;
  notePastStep("m", done, NOW - 48 * H);
  const { said, past } = realBrokerDeps().asked;
  expect(said("m").map((s) => s.text)).toEqual(["hapus draf lama", "hapus arsip"]);
  expect(past("m")).toEqual([{ ...done, at: NOW - 48 * H }]);
  const questions: OrderQuestion[] = [];
  const check: OrderCheck = { warm() {}, ask: async (q) => (questions.push(q), "unsure"), rest: async () => {} };
  await heOrdered({ app: "Browser", window: "Drafts", does: done.does, kind: "delete" }, { id: "m", now: NOW, check });
  expect(questions).toMatchObject([{
    said: [{ text: "hapus draf lama", minutes: 72 * 60 }, { text: "hapus arsip", minutes: 30 * 60 }], before: [{ ...done, minutes: 48 * 60 }],
  }]);
});
