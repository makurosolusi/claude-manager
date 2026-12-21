import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, listInbox } from "../src/tasks/tasks.inbox.ts";
import { moveInbox } from "../src/tasks/tasks.inbox.move.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
function db() {
  const d = mkdtempSync(join(tmpdir(), "inbox-move-"));
  dirs.push(d);
  return openTasksDb(join(d, "tasks.db"));
}
const NOW = 1_000_000; // test-only clock
const TO = { managerId: "pm", project: "-shop", cwd: "/shop" };

test("moves only the open rows the source owns, in one go, and returns them oldest first", () => {
  const d = db();
  const a = capture(d, { managerId: "central", project: "-c", cwd: "/c", uuid: "u1", text: "fix the shop checkout page", channel: "web" }, NOW + 2).id!;
  const b = capture(d, { managerId: "central", project: "-c", cwd: "/c", uuid: "u2", text: "add dark mode to the shop", channel: "web" }, NOW + 1).id!;
  const other = capture(d, { managerId: "else", project: "-e", cwd: "/e", uuid: "u3", text: "rename the blog header", channel: "web" }, NOW).id!;
  const filed = capture(d, { managerId: "central", project: "-c", cwd: "/c", uuid: "u4", text: "update the shop footer", channel: "web" }, NOW).id!;
  d.run("UPDATE task_inbox SET state = 'filed' WHERE id = ?", [filed]);

  const moved = moveInbox(d, [a, b, other, filed, 999], "central", TO);
  expect(moved.map((r) => r.id)).toEqual([b, a]);
  expect(moved.every((r) => r.managerId === "pm" && r.project === "-shop" && r.cwd === "/shop")).toBe(true);
  expect(listInbox(d, { managerId: "pm" }).map((r) => r.text)).toEqual(["add dark mode to the shop", "fix the shop checkout page"]);
  expect(listInbox(d, { managerId: "else" })).toHaveLength(1);
  expect(listInbox(d, { managerId: "central", state: "filed" })).toHaveLength(1);
});

test("an empty or junk id list moves nothing", () => {
  const d = db();
  capture(d, { managerId: "central", project: "-c", cwd: "/c", uuid: "u1", text: "fix the shop checkout page", channel: "web" }, NOW);
  expect(moveInbox(d, [], "central", TO)).toEqual([]);
  expect(moveInbox(d, [0, -1, 1.5], "central", TO)).toEqual([]);
  expect(listInbox(d, { managerId: "central" })).toHaveLength(1);
});
