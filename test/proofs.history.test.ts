import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { requestDetail } from "../src/board/requests.host.ts";
import { detailProofs, insertProof, newestProof, proofsOf, type ProofRow } from "../src/proofs/proofs.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskDetail } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

// T-1737: the pictures a manager shared stay with the task and the request, not only in the chat.

const home = useTempHome();
const MANAGER = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const NOW = 5000; // test-only

const row = (taskId: number, at: number, over: Partial<ProofRow> = {}): ProofRow => ({
  taskId, managerId: MANAGER, kind: "picture", caption: `at ${at}`, beforeFile: null, beforeAt: null, afterFile: "/a.webp", afterAt: 1,
  width: 1, height: 1, bytes: 1, at, source: `s${at}`, posterFile: null, ms: null, ...over,
});

/** A request with one step, filed the way the host files it. */
function rig() {
  const path = join(home.app, "tasks", "tasks.db");
  const db = openTasksDb(path);
  const id = capture(db, { managerId: MANAGER, project: "-p", cwd: "/p", uuid: "msg-1", text: "make it tidy please", channel: "web" }, NOW).id!;
  const request = fileRows({ db, now: () => NOW }, { ids: [id], action: "task", title: "Tidy the whole page", force: true, by: "manager:test" }).task!;
  const step = upsertTask(db, { source: "manager", project: "-p", cwd: "/p", title: "Fix the header", parentId: request.id }, "owner:loopback", NOW).task;
  const other = upsertTask(db, { source: "manager", project: "-p", cwd: "/p", title: "Something else" }, "owner:loopback", NOW).task;
  return { db, path, request: request.id, step: step.id, other: other.id };
}

describe("a piece of work's proofs", () => {
  test("newest first, of the whole family only, with when each was shared", () => {
    const { db, request, step, other } = rig();
    insertProof(db, row(request, 10));
    insertProof(db, row(step, 30));
    insertProof(db, row(request, 20));
    insertProof(db, row(other, 40));
    const all = proofsOf(db, [request, step], 20);
    expect(all.items.map((p) => [p.task, p.at])).toEqual([[step, 30], [request, 20], [request, 10]]);
    expect(all.total).toBe(3);
    expect(newestProof(db, [request, step])).not.toHaveProperty("at");
    expect(proofsOf(db, [], 20)).toEqual({ items: [], total: 0 });
  });

  test("the details carry the newest 20 and count them all", () => {
    const { db, request } = rig();
    for (let at = 1; at <= 25; at++) insertProof(db, row(request, at));
    const { proofs } = detailProofs(db, [{ id: request, title: "Tidy the whole page" }]);
    expect(proofs!.items).toHaveLength(20);
    expect(proofs!.items[0]!.at).toBe(25);
    expect(proofs!.total).toBe(25);
  });

  test("a task's and a request's details carry them, a step's under its title", () => {
    const { db, path, request, step } = rig();
    insertProof(db, row(request, 10));
    insertProof(db, row(step, 30));
    const t = startTasks({ reg: { list: () => [] } as never, log: () => undefined, budgetPaused: () => false, dbPath: path, everyMs: 3_600_000 });
    const get = t.handlers["tasks.get"] as (a: unknown, c: unknown) => TaskDetail;
    try {
      for (const detail of [get({ id: request }, {}), requestDetail(db, () => null, request, NOW)]) {
        expect(detail.proofs!.total).toBe(2);
        expect(detail.proofs!.items.map((p) => p.step)).toEqual(["Fix the header", undefined]);
      }
      expect(get({ id: step }, {}).proofs!.items.map((p) => p.step)).toEqual([undefined]);
    } finally {
      t.dispose();
    }
  });

  test("a read that fails is logged and leaves the details whole", () => {
    const { db, path, request } = rig();
    const lines: string[] = [];
    const t = startTasks({ reg: { list: () => [] } as never, log: (l) => lines.push(l), budgetPaused: () => false, dbPath: path, everyMs: 3_600_000 });
    const warn = console.warn;
    console.warn = (l: string) => void lines.push(l);
    try {
      db.run("ALTER TABLE task_proofs RENAME COLUMN caption TO broken"); // only the proof listing reads it
      const task = (t.handlers["tasks.get"] as (a: unknown, c: unknown) => TaskDetail)({ id: request }, {});
      const asked = requestDetail(db, () => null, request, NOW);
      expect(task.task.id).toBe(request);
      expect(task.subtasks).toHaveLength(1);
      expect(asked.messages).toHaveLength(1);
      expect(task).not.toHaveProperty("proofs");
      expect(asked).not.toHaveProperty("proofs");
      expect(lines.filter((l) => l.startsWith(`proofs: reading those of T-${request} failed`))).toHaveLength(2);
    } finally {
      console.warn = warn;
      t.dispose();
    }
  });
});
