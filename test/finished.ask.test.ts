import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { ASK_QUIET_MS, ASK_STALE_MS, startFinish } from "../src/tasks/tasks.finish.ts";
import { gitCheck } from "../src/tasks/tasks.git.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import type { SyncCtx } from "../src/tasks/tasks.sync.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";

// When a finished request is offered to the owner to close (docs/plans/finished-by-proof.md).

const root = mkdtempSync(join(tmpdir(), "finished-ask-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const T0 = 1_800_000_000_000;
let n = 0;

/** One request in review since T0, asked about `after` later; `here` = its chat still exists; `step` adds a step in review. */
function offered(after: number, here: boolean, step = false): number[] {
  const db = openTasksDb(join(root, `t${n++}`, "tasks.db"));
  const id = upsertTask(db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "a request", source: "owner", kind: "request", status: "review" }, "host", T0).task.id;
  if (step) upsertTask(db, { project: "-tmp-proj", cwd: "/tmp/proj", managerId: MID, title: "a step", source: "manager", parentId: id, status: "review" }, "host", T0);
  const host = fakeReg(here ? [{ id: MID, cwd: "/tmp/proj", projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: null }] : []);
  const s: SyncCtx = { db, host, git: gitCheck(() => undefined), log: () => {}, now: () => T0 + after, record: () => null, brainDone: () => undefined, since: 0, reviewChecked: new Map() };
  return startFinish(s).asks().items.map((x) => (x.id === id ? 1 : 0));
}

describe("a finished request is offered to the owner", () => {
  test("not after two days while its chat exists", () => expect(offered(2 * ASK_QUIET_MS, true)).toEqual([]));
  test("after a day once its chat is gone", () => expect(offered(2 * ASK_QUIET_MS, false)).toEqual([1]));
  test("with a step still in review: after a day only once its chat is gone", () => {
    const after = ASK_QUIET_MS + 3_600_000;
    expect(offered(after, false, true)).toEqual([1]);
    expect(offered(after, true, true)).toEqual([]);
  });
  test("after 14 quiet days also while its chat exists", () => expect(offered(ASK_STALE_MS, true)).toEqual([1]));
});
