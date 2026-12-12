import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import { clearGitDebtCache } from "../src/board/board.git.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { applyStep, upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

// Found by the Work board browser check (feature/work-board): a task closed on an unverified report is debt ("unverified claims"),
// but the debt vanishes from the live board once the next closing card is written, while the card itself still lists it.

const home = useTempHome();
const MID = "aaaaaaaa-0000-4000-8000-000000000002"; // test-only
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only

const REC = (cwd: string): ManagerRecord => ({ id: MID, cwd, brainKey: "bk", projectKey: "pk", status: "working" }) as ManagerRecord;

function setup() {
  const cwd = mkdtempSync(join(tmpdir(), "cm-board-e2e-")); // not a git repo: no git debt, so the unverified claim is the only debt
  const reg: BoardReg = { list: () => [REC(cwd)], workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "thinking", shells: [] }) };
  const db: Database = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const board = startBoard({ reg, db, log: () => {}, now: () => T0 + 60_000 });
  const { task } = upsertTask(db, { project: "pk", cwd, title: "Wire the Switch now button", source: "manager", managerId: MID, status: "in_progress" }, "test", T0);
  applyStep(db, task, { status: "done", why: null, unverified: true, history: [] }, "test", T0 + 1_000);
  return { board, task };
}

beforeEach(() => clearGitDebtCache());

describe("Work board: unverified claims stay debt until verified", () => {
  test("the closing card lists a task closed on an unverified report", async () => {
    const s = setup();
    const { card } = await s.board.handlers["board.close"]!({ managerId: MID }, undefined as never);
    expect(card.debt.map((d) => d.kind)).toEqual(["unverified"]);
    expect(card.state).toBe("done-debt");
  });

  test("after that card, the board's Debt still lists it (and the card still says 1 debt)", async () => {
    const s = setup();
    const { card } = await s.board.handlers["board.close"]!({ managerId: MID }, undefined as never);
    const b = await s.board.handlers.board!({ managerId: MID }, undefined as never);
    expect(b.card?.debt.length).toBe(card.debt.length);
    // Fails today: the done task is only read "since the previous card", so Debt shows 0 while the card shows 1.
    expect(b.debt.map((d) => d.kind)).toEqual(["unverified"]);
  });
});
