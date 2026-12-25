import { describe, expect, test } from "bun:test";
import { mirrorOps, nextEpoch, parentOf, type MirrorState } from "../src/tasks/tasks.mirror.ts";
import type { TraceEvent } from "../src/supervise/worker.trace.ts";

const s0: MirrorState = { managerId: "m", epoch: 0, createdN: 0, pending: {} };
const none = () => false;
const create = (id: string, subject: string, description = ""): TraceEvent => ({ kind: "call", seq: 0, id, name: "TaskCreate", edit: false, ts: null, input: { subject, description } });
const result = (id: string, text: string, isError = false): TraceEvent => ({ kind: "result", id, isError, exit: isError ? null : 0, text, ts: null });
const update = (input: Record<string, unknown>): TraceEvent => ({ kind: "call", seq: 0, id: "u", name: "TaskUpdate", edit: false, ts: null, input });

describe("TaskCreate", () => {
  test("the id comes from the result text 'Task #N created successfully'", () => {
    const r = mirrorOps([create("a", "Build parser", "the parser"), result("a", "Task #7 created successfully: Build parser")], s0, none);
    expect(r.ops).toEqual([{ op: "create", scope: "m:0", extId: "7", title: "Build parser", body: "the parser", parent: null }]);
    expect(r.state.createdN).toBe(7);
  });
  test("without an id in the result the counter is used; an error result drops the call", () => {
    const r = mirrorOps([create("a", "one"), result("a", "ok"), create("b", "two"), result("b", "boom", true), create("c", "three"), result("c", "done")], s0, none);
    expect(r.ops.map((o) => o.op === "create" && [o.extId, o.title])).toEqual([["1", "one"], ["2", "three"]]);
  });
  test("a call whose result is in the next read waits in pending", () => {
    const a = mirrorOps([create("a", "split")], s0, none);
    expect(a.ops).toEqual([]);
    expect(a.state.pending).toEqual({ a: { title: "split", body: "" } });
    const b = mirrorOps([result("a", "Task #1 created successfully: split")], a.state, none);
    expect(b.ops).toMatchObject([{ op: "create", extId: "1", title: "split" }]);
    expect(b.state.pending).toEqual({});
  });
  test("parent: #n or T-n in the description", () => {
    expect(parentOf("sub of parent: #2")).toEqual({ ext: "2" });
    expect(parentOf("Parent: T-41")).toEqual({ id: 41 });
    expect(parentOf("no parent")).toBeNull();
    const r = mirrorOps([create("a", "child", "parent: #1"), result("a", "Task #2 created successfully: child")], s0, none);
    expect(r.ops[0]).toMatchObject({ parent: { ext: "1" } });
  });
});

describe("epochs", () => {
  test("a number that already exists in the scope starts a new epoch", () => {
    const r = mirrorOps([create("a", "x"), result("a", "Task #1 created successfully: x")], { ...s0, createdN: 3 }, (scope, ext) => scope === "m:0" && ext === "1");
    expect(r.ops).toMatchObject([{ scope: "m:1", extId: "1" }]);
    expect(r.state).toMatchObject({ epoch: 1, createdN: 1 });
  });
  test("a repeat within the same read also starts one, and later updates use the new scope", () => {
    const r = mirrorOps([create("a", "x"), result("a", "Task #1 created successfully: x"), create("b", "y"), result("b", "Task #1 created successfully: y"), update({ taskId: "1", status: "completed" })], s0, none);
    expect(r.ops.map((o) => [o.op, o.scope, o.extId])).toEqual([["create", "m:0", "1"], ["create", "m:1", "1"], ["status", "m:1", "1"]]);
  });
  test("nextEpoch (a new transcript) resets the counter and pending", () => {
    expect(nextEpoch({ managerId: "m", epoch: 2, createdN: 9, pending: { a: { title: "t", body: "" } } })).toEqual({ managerId: "m", epoch: 3, createdN: 0, pending: {} });
  });
});

describe("TaskUpdate", () => {
  test("the id is taskId, id or task_id; statuses map; deleted is kept", () => {
    const r = mirrorOps([update({ taskId: "1", status: "in_progress" }), update({ id: 2, status: "pending" }), update({ task_id: "3", status: "deleted" }), update({ taskId: "4", status: "completed" })], s0, none);
    expect(r.ops.map((o) => o.op === "status" && [o.extId, o.to])).toEqual([["1", "in_progress"], ["2", "todo"], ["3", "deleted"], ["4", "completed"]]);
  });
  test("subject, description and owner become one fields op; no id or an unknown status gives nothing", () => {
    const r = mirrorOps([update({ taskId: "1", subject: "New", description: "Body", owner: "ana" }), update({ status: "completed" }), update({ taskId: "2", status: "weird" })], s0, none);
    expect(r.ops).toEqual([{ op: "fields", scope: "m:0", extId: "1", patch: { title: "New", body: "Body", assigneeName: "ana" } }]);
  });
  test("addBlockedBy gives one link per entry, addBlocks the reverse", () => {
    const r = mirrorOps([update({ taskId: "3", addBlockedBy: ["1", 2], addBlocks: ["4"] }), update({ taskId: "5", addBlockedBy: "1" })], s0, none);
    expect(r.ops).toEqual([
      { op: "link", scope: "m:0", extId: "3", waitsFor: "1" },
      { op: "link", scope: "m:0", extId: "3", waitsFor: "2" },
      { op: "link", scope: "m:0", extId: "4", waitsFor: "3" },
    ]);
  });
  test("the input state is not mutated", () => {
    const st: MirrorState = { ...s0, pending: {} };
    mirrorOps([create("a", "x")], st, none);
    expect(st.pending).toEqual({});
  });
});
