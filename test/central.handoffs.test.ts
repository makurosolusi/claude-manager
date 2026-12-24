import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addHandoff, HANDOFF_KEEP_MS, HANDOFFS_MAX, listHandoffs, stampReport, type NewHandoff } from "../src/host/central.handoffs.ts";
import { openTasksDb, TASKS_SCHEMA_VERSION } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";

const root = mkdtempSync(join(tmpdir(), "central-handoffs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const NOW = 1_800_000_000_000;
const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"; // test-only fake token

let db: Database;
let path: string;
let n = 0;
beforeEach(() => void (db = openTasksDb((path = join(root, `t${n++}`, "tasks.db")))));

const handoff = (o: Partial<NewHandoff> = {}): NewHandoff => ({
  at: NOW, project: "shop", cwd: "/w/shop", managerId: "pm", text: "fix the checkout", inboxIds: [], delivered: "turn", ...o,
});

describe("central handoffs", () => {
  test("newest first, masked and cut to one line of 140, at most HANDOFFS_MAX", () => {
    for (let i = 0; i < HANDOFFS_MAX; i++) addHandoff(db, handoff({ text: `job ${i}` }));
    addHandoff(db, handoff({ text: `use ${TOKEN}\n${"long ".repeat(60)}`, delivered: "held" }));
    const list = listHandoffs(db, NOW);
    expect(list).toHaveLength(HANDOFFS_MAX);
    expect(list[0]).toMatchObject({ project: "shop", managerId: "pm", delivered: "held", tasks: [], report: null });
    expect(list[0]!.text).toHaveLength(140);
    expect(list[0]!.text).not.toContain("\n");
    expect(list[1]!.text).toBe(`job ${HANDOFFS_MAX - 1}`);
    expect(JSON.stringify(db.query("SELECT text FROM central_handoffs").all())).not.toContain(TOKEN);
  });

  test("tasks follow the owner requests that moved with the handoff", () => {
    const inbox = capture(db, { managerId: "pm", project: "-w-shop", cwd: "/w/shop", uuid: "u1", text: "fix it", channel: "web" }, NOW).id!;
    const task = db.query<{ id: number }, [number, number]>(`INSERT INTO tasks (project, cwd, scope, title, status, source, created_at, updated_at)
      VALUES ('-w-shop', '/w/shop', 'x', 'fix it', 'in_progress', 'owner', ?, ?) RETURNING id`).get(NOW, NOW)!.id;
    addHandoff(db, handoff({ inboxIds: [inbox] }));
    expect(listHandoffs(db, NOW)[0]!.tasks).toEqual([]); // not filed yet
    db.query("UPDATE task_inbox SET task_id = ? WHERE id = ?").run(task, inbox);
    expect(listHandoffs(db, NOW)[0]!.tasks).toEqual([{ id: task, status: "in_progress" }]);
  });

  test("a report stamps only that manager's latest handoff, with its title masked", () => {
    addHandoff(db, handoff({ text: "first" }));
    addHandoff(db, handoff({ text: "second" }));
    addHandoff(db, handoff({ text: "blog", managerId: "other" }));
    stampReport(db, "pm", { kind: "done", title: `done with ${TOKEN}`, at: NOW + 5 });
    stampReport(db, "nobody", { kind: "done", title: "ignored", at: NOW });
    const [blog, second, first] = listHandoffs(db, NOW);
    expect(second!.report).toMatchObject({ kind: "done", at: NOW + 5 });
    expect(second!.report!.title).toStartWith("done with ");
    expect(second!.report!.title).not.toContain(TOKEN);
    expect([blog!.report, first!.report]).toEqual([null, null]);
  });

  test("rows older than 90 days are deleted", () => {
    addHandoff(db, handoff({ at: NOW - HANDOFF_KEEP_MS - 1, text: "old" }));
    addHandoff(db, handoff({ at: NOW - HANDOFF_KEEP_MS, text: "kept" }));
    expect(listHandoffs(db, NOW).map((h) => h.text)).toEqual(["kept"]);
    expect(db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM central_handoffs").get()!.n).toBe(1);
  });

  test("a database from before the table opens unchanged: same version, its rows kept, the table added", () => {
    capture(db, { managerId: "pm", project: "-w-shop", cwd: "/w/shop", uuid: "u-old", text: "kept row", channel: "web" }, NOW);
    db.run("DROP TABLE central_handoffs");
    db.close();
    db = openTasksDb(path);
    expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(TASKS_SCHEMA_VERSION);
    expect(db.query<{ text: string }, []>("SELECT text FROM task_inbox").all()).toEqual([{ text: "kept row" }]);
    expect(listHandoffs(db, NOW)).toEqual([]);
  });
});
