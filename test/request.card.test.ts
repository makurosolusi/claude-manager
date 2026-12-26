import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { Board } from "../src/board/board.types.ts";
import { CARDS_MAX } from "../src/board/request.card.types.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { insertProof } from "../src/proofs/proofs.store.ts";
import type { RequestsPage } from "../src/tasks/requests.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { addHistory, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const CHAT = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only

/** A title long enough for a request. */
const named = (title: string) => `sample request: ${title}`;

function setup() {
  const db: Database = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const reg: BoardReg = {
    list: () => [{ id: CHAT, cwd: home.home, projectKey: "-p", status: "working" } as ManagerRecord],
    workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }),
  };
  const logs: string[] = [];
  const board = startBoard({ reg, db, log: (l) => logs.push(l), now: () => NOW });
  let n = 0;
  const say = (text: string, when: number, managerId = CHAT, channel: "web" | "backfill" = "web") =>
    capture(db, { managerId, project: "-p", cwd: "/p", uuid: `u${++n}`, text, channel }, when).id!;
  const ask = (title: string, when: number, managerId = CHAT, channel: "web" | "backfill" = "web") =>
    fileRows({ db, now: () => when }, { ids: [say(title, when, managerId, channel)], action: "task", title: named(title), force: true, by: "manager:test" }).task!;
  const merge = (into: number, when: number, managerId = CHAT) =>
    fileRows({ db, now: () => when }, { ids: [say(`more about ${into}`, when, managerId)], action: "merge", into, by: "manager:test" });
  const step = (parentId: number, title: string) =>
    upsertTask(db, { project: "-p", cwd: "/p", managerId: CHAT, title, source: "manager", status: "in_progress", parentId }, "manager:test", NOW).task;
  const run = (taskId: number, startedAt: number, role = "coder") =>
    upsertRun(db, { taskId, managerId: CHAT, runKey: `r${taskId}-${startedAt}`, role, startedAt, agentId: null, name: null, model: null, wstatus: "running", link: "explicit", rid: null });
  const proof = (taskId: number, at: number, extra: { before?: string; poster?: string } = {}) =>
    insertProof(db, {
      taskId, managerId: CHAT, kind: "picture", caption: `proof ${at}`, beforeFile: extra.before ?? null, beforeAt: extra.before ? at - 1 : null,
      afterFile: `/proofs/${at}.webp`, afterAt: at, width: 1, height: 1, bytes: 1, at, source: `${at}`, posterFile: extra.poster ?? null, ms: null,
    });
  const read = () => board.handlers.board!({ managerId: CHAT } as never, {} as never) as Promise<Board>;
  const rows = () => board.handlers["tasks.requests"]!({ project: "-p", tz: "UTC" } as never, {} as never) as Promise<RequestsPage>;
  return { db, say, ask, merge, step, run, proof, read, rows, logs };
}

describe("board cards", () => {
  test("each card's row equals the row of tasks.requests, in every state", async () => {
    const s = setup();
    const titles = ["planned", "working", "in review", "stuck", "parked", "done", "dropped", "held"];
    const ids = new Map(titles.map((t, i) => [t, s.ask(t, NOW - 10_000 + i).id]));
    s.run(ids.get("working")!, NOW - 500);
    for (const [title, status] of [["in review", "review"], ["stuck", "blocked"], ["done", "done"], ["dropped", "cancelled"], ["held", "backlog"]]) {
      s.db.run("UPDATE tasks SET status = ? WHERE id = ?", [status!, ids.get(title!)!]);
    }
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [ids.get("parked")!]);
    const cards = (await s.read()).cards!;
    const rows = (await s.rows()).days.flatMap((d) => d.rows);
    expect(cards.map((c) => c.row.title)).toEqual([...titles].reverse().map(named));
    for (const card of cards) expect(card.row).toEqual(rows.find((r) => r.id === card.row.id)!);
    expect(new Set(cards.map((c) => c.row.state)).size).toBeGreaterThan(4);
  });

  test("two messages on one request: one card under the first, dated like Your requests", async () => {
    const s = setup();
    const elsewhere = s.ask("asked in another chat first", NOW - 9000, OTHER);
    s.merge(elsewhere.id, NOW - 5000); // u2
    s.merge(elsewhere.id, NOW - 4000); // u3
    const [card, ...rest] = (await s.read()).cards!;
    expect(rest).toEqual([]);
    expect(card).toMatchObject({ anchor: "u2", row: { id: elsewhere.id, askedAt: NOW - 9000, saidAt: NOW - 4000 } });
  });

  test("a merged message follows its request; backfilled and unfiled messages get no card", async () => {
    const s = setup();
    s.ask("read from an old transcript", NOW - 3000, CHAT, "backfill");
    s.say("not filed yet", NOW - 2000);
    expect((await s.read()).cards).toBeUndefined();
    const target = s.ask("the target", NOW - 1000, OTHER);
    s.merge(target.id, NOW);
    expect((await s.read()).cards!.map((c) => c.row.id)).toEqual([target.id]);
  });

  test("only the requests he wrote about last, the latest first", async () => {
    const s = setup();
    const ids = Array.from({ length: CARDS_MAX + 2 }, (_, i) => s.ask(`request ${i}`, NOW - 100_000 + i * 1000).id);
    s.merge(ids[0]!, NOW);
    const got = (await s.read()).cards!.map((c) => c.row.id);
    expect(got).toHaveLength(CARDS_MAX);
    expect(got.slice(0, 2)).toEqual([ids[0]!, ids.at(-1)!]);
    expect(got).not.toContain(ids[1]!);
  });

  test("open runs: oldest first, at most 3, all counted; an ended run and a closed request name nobody", async () => {
    const s = setup();
    const t = s.ask("build the page", NOW - 9000);
    const steps = ["one", "two", "three", "four"].map((title) => s.step(t.id, title));
    steps.forEach((st, i) => s.run(st.id, NOW - 100 * (i + 1)));
    s.run(t.id, NOW - 9000, "tester");
    s.db.run("UPDATE task_runs SET ended_at = ? WHERE task_id = ?", [NOW, t.id]);
    const card = (await s.read()).cards![0]!;
    expect(card.running).toBe(4);
    expect(card.runs).toEqual([4, 3, 2].map((n) => ({ who: "Builder", step: steps[n - 1]!.title, since: NOW - 100 * n })));
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [t.id]);
    expect((await s.read()).cards![0]).toMatchObject({ runs: [], running: 0 });
  });

  test("the newest proof of the request or its steps", async () => {
    const s = setup();
    const t = s.ask("show it", NOW - 9000);
    const st = s.step(t.id, "shoot it");
    const stranger = s.ask("another one", NOW - 10_000);
    expect((await s.read()).cards![0]).not.toHaveProperty("proof");
    s.proof(t.id, 100);
    const id = s.proof(st.id, 200, { before: "/proofs/before.webp", poster: "/proofs/poster.webp" });
    s.proof(stranger.id, 300);
    expect((await s.read()).cards![0]!.proof).toEqual({
      cmProof: id, task: st.id, kind: "picture", caption: "proof 200", after: { file: "/proofs/200.webp", at: 200 }, before: { file: "/proofs/before.webp", at: 199 }, poster: "/proofs/poster.webp", width: 1, height: 1,
    });
  });

  test("a reopened request is open again with the decision on its row", async () => {
    const s = setup();
    const t = s.ask("fix the header", NOW - 9000);
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [t.id]);
    expect((await s.read()).cards![0]!.row.state).toBe("done");
    s.db.run("UPDATE tasks SET status = 'todo' WHERE id = ?", [t.id]);
    addHistory(s.db, t.id, { kind: "field", field: "decision", new: "reopen", why: "still crooked", ref: JSON.stringify({ from: "done", to: "todo" }) }, "owner:loopback", NOW);
    const { row } = (await s.read()).cards![0]!;
    expect(row).toEqual((await s.rows()).days[0]!.rows[0]!);
    expect(row).toMatchObject({ state: "next", decision: { act: "reopen", by: "owner", at: NOW, why: "still crooked" } });
  });

  test("a failing card read leaves the rest of the board, with one log line", async () => {
    const s = setup();
    s.ask("still shown elsewhere", NOW - 1000);
    s.db.run("DROP TABLE task_proofs");
    const board = await s.read();
    expect(board.cards).toBeUndefined();
    expect(board.fates).toHaveLength(1);
    expect(board.topics).toHaveLength(1);
    expect(s.logs.filter((l) => l.includes("no cards"))).toHaveLength(1);
  });
});
