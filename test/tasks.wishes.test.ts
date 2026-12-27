import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture } from "../src/tasks/tasks.inbox.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { addWishes, checkWishes, mustList, openWishes, settleWishes, wishesOf } from "../src/tasks/tasks.wishes.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const BY = "manager:m1";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-wishes-"));
  dirs.push(dir);
  const db = openTasksDb(join(dir, "tasks.db"));
  const add = (o: { project?: string; parentId?: number; kind?: "request"; status?: "todo" | "done" } = {}) =>
    upsertTask(db, { project: o.project ?? "-p", cwd: "/p", title: "Add a report page", source: "owner", status: o.status ?? "todo", ...(o.kind ? { kind: o.kind } : {}), ...(o.parentId ? { parentId: o.parentId } : {}) }, BY, 1).task.id;
  const say = (id: number, text: string) => {
    const row = capture(db, { managerId: "m1", project: "-p", cwd: "/p", uuid: crypto.randomUUID(), text, channel: "web" }, 1).id!;
    db.run("UPDATE task_inbox SET state = 'filed', task_id = ? WHERE id = ?", [id, row]);
  };
  return { db, add, say };
}

describe("checkWishes", () => {
  test("flattens spaces, masks secrets and keeps the same line once", () => {
    const [a, b] = checkWishes(["Dark\n  mode", "Dark mode", "use token=ghp_abcdefghijklmnopqrstuvwxyz0123456789"]);
    expect(a).toBe("Dark mode");
    expect(b).not.toContain("ghp_abcdefghij");
  });

  test.each([[[]], [["ok"]], [[5]], ["Dark mode"], [["x".repeat(161)]], [Array.from({ length: 13 }, (_, i) => `wish ${i}`)]])("refuses %p", (raw) => {
    expect(() => checkWishes(raw)).toThrow(/1 to 12 lines of 3 to 160 characters/);
  });
});

describe("mustList", () => {
  test("only a request without a list, with long words or two messages", () => {
    const s = setup();
    const short = s.add({ kind: "request" });
    s.say(short, "a".repeat(400));
    expect(mustList(s.db, short)).toBe(false);
    const long = s.add({ kind: "request" });
    s.say(long, "b".repeat(401));
    expect(mustList(s.db, long)).toBe(true);
    const two = s.add({ kind: "request" });
    s.say(two, "please fix the header");
    s.say(two, "and the footer as well");
    expect(mustList(s.db, two)).toBe(true);
    addWishes(s.db, two, ["Fix the header"], BY, 1);
    expect(mustList(s.db, two)).toBe(false);
    const step = s.add();
    s.say(step, "c".repeat(500));
    expect(mustList(s.db, step)).toBe(false);
  });
});

describe("settleWishes", () => {
  test("keeps state, note, where it moved, by and time; a text adds a wish and settles it", () => {
    const s = setup();
    const id = s.add({ kind: "request" });
    const other = s.add();
    addWishes(s.db, id, ["Dark mode", "Bigger text"], BY, 1);
    settleWishes(s.db, id, [{ n: 1, state: "done" }, { n: 2, state: "moved", to: other }, { text: "Export", state: "dropped", note: "not needed" }], BY, 9);
    expect(wishesOf(s.db, id)).toEqual([
      { n: 1, text: "Dark mode", state: "done", note: null, at: 9, by: BY },
      { n: 2, text: "Bigger text", state: "moved", note: `moved to T-${other}`, at: 9, by: BY },
      { n: 3, text: "Export", state: "dropped", note: "not needed", at: 9, by: BY },
    ]);
    expect(openWishes(s.db, id)).toEqual([]);
    expect(() => settleWishes(s.db, id, [{ n: 1, state: "done" }], BY, 10)).toThrow("wish 1 is answered already");
  });

  test("each wrong answer is refused with its own sentence", () => {
    const s = setup();
    const id = s.add({ kind: "request" });
    const step = s.add({ parentId: id });
    const closed = s.add({ status: "done" });
    const foreign = s.add({ project: "-other" });
    addWishes(s.db, id, ["Dark mode", "Bigger text"], BY, 1);
    const run = (...a: Parameters<typeof settleWishes>[2][number][]) => () => s.db.transaction(() => settleWishes(s.db, id, a, BY, 2))();
    expect(run({ n: 1, state: "dropped" })).toThrow("dropped without a reason");
    expect(run({ n: 1, state: "moved" })).toThrow("moved without `to`");
    expect(run({ n: 1, state: "moved", to: closed })).toThrow("it is done");
    expect(run({ n: 1, state: "moved", to: foreign })).toThrow("another project");
    expect(run({ n: 1, state: "moved", to: id })).toThrow("this request or a step of it");
    expect(run({ n: 1, state: "moved", to: step })).toThrow("this request or a step of it");
    expect(run({ n: 7, state: "done" })).toThrow("has no wish 7");
    expect(run({ n: 1, state: "done" }, { n: 1, state: "done" })).toThrow("answered twice");
    expect(run({ state: "done" })).toThrow("either `n` or `text`");
    expect(openWishes(s.db, id)).toHaveLength(2);
  });
});
