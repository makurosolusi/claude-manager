import { expect, test } from "bun:test";
import type { Caller } from "../src/control/control.caller.ts";
import { checkValues, requestOf } from "../src/control/control.run.ts";
import { findOp } from "../src/control/ops.catalog.ts";

const caller: Caller = { agent: true, id: "m1", by: "manager:m1" }; // test-only
const plan = (id: string, raw: Record<string, unknown>) => {
  const op = findOp(id)!;
  return requestOf(op, checkValues(op, raw), caller);
};

test("tasks.file sends the route's body: one inbox row, `new` as `task`, priority as its number", () => {
  expect(plan("tasks.file", { row: 4, action: "new", title: "Fix the login redirect", priority: "high" })).toEqual({
    method: "POST", path: "/api/tasks/inbox/file", body: { title: "Fix the login redirect", action: "task", ids: [4], priority: 1 },
  });
  expect(plan("tasks.file", { row: "7", action: "merge", into: 3 }).body).toEqual({ action: "merge", ids: [7], into: 3 });
});

test("tasks.file splits wishes by line and passes the answer", () => {
  expect(plan("tasks.file", { row: 4, action: "new", wishes: "Dark mode\n\nExport" }).body).toEqual({ action: "task", ids: [4], wishes: ["Dark mode", "Export"] });
  expect(plan("tasks.file", { row: 4, action: "question", answer: "Yes." }).body).toEqual({ action: "question", ids: [4], answer: "Yes." });
});

test("tasks.file passes stillWrong as a yes or no", () => {
  expect(plan("tasks.file", { row: 4, action: "merge", into: 3, stillWrong: "false" }).body).toEqual({ action: "merge", ids: [4], into: 3, stillWrong: false });
  expect(() => checkValues(findOp("tasks.file")!, { row: 4, action: "merge", stillWrong: "maybe" })).toThrow(/stillWrong/);
});

test("tasks.file passes the minutes as a number", () => {
  expect(plan("tasks.file", { row: 4, action: "new", minutes: "15" }).body).toEqual({ action: "task", ids: [4], minutes: 15 });
});

test("the other task operations reach their routes", () => {
  expect(plan("tasks.inbox", { project: "p", limit: 5 })).toMatchObject({ method: "GET", path: "/api/tasks/inbox?project=p&limit=5" });
  expect(plan("tasks.doc-new", { cwd: "/p", kind: "plan", title: "Ship it" })).toMatchObject({ path: "/api/tasks/docs", body: { cwd: "/p", kind: "plan", title: "Ship it" } });
  expect(plan("tasks.show", { task: "T-12" })).toMatchObject({ method: "GET", path: "/api/tasks/T-12/brief" });
  expect(plan("tasks.show", { task: 12 })).toMatchObject({ method: "GET", path: "/api/tasks/12/brief" });
  expect(plan("tasks.rename", { id: 5, title: "Tambah mode gelap", label: "Mode gelap" })).toEqual({ method: "POST", path: "/api/tasks/5/rename", body: { title: "Tambah mode gelap", label: "Mode gelap" } });
  expect(plan("tasks.promote", { id: "5" })).toMatchObject({ method: "POST", path: "/api/tasks/5/promote" });
  expect(plan("tasks.close", { id: "5", reason: "not needed" })).toMatchObject({ path: "/api/tasks/5/close", body: { reason: "not needed" } });
});

test("a missing or unknown input is refused by name", () => {
  const file = findOp("tasks.file")!;
  expect(() => checkValues(file, { action: "new" })).toThrow(/row is required/);
  expect(() => checkValues(file, { row: 1, action: "burn" })).toThrow(/action: expected one of/);
  expect(() => checkValues(findOp("tasks.close")!, { id: "5" })).toThrow(/reason is required/);
});
