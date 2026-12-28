import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { guardDocPath, indexDocs, writeIfUnchanged } from "../src/tasks/tasks.docs.ts";
import { docStatus, parseDoc, patchChecklist, setHeaderKey, taskNosInTitle } from "../src/tasks/tasks.docs.parse.ts";
import { docClose, docNew, docPromote } from "../src/tasks/tasks.docs.write.ts";
import { applyStep, getTask, listTasks, updateFields, upsertTask } from "../src/tasks/tasks.store.ts";
import type { Task } from "../src/tasks/tasks.types.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const PLAN = `---
kind: plan
status: active
research: docs/research/login-flow.md
---
# Rework the login flow

## Steps
- [ ] Add the session table
- [x] Write the migration
- [ ] Add the session table

## Notes
- [ ] not a step
`;
const RESEARCH = "---\nkind: research\nstatus: open\n---\n# How should login work?\n\n## Question\n";

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tasks-docs-")));
  dirs.push(root);
  mkdirSync(join(root, "docs/plans"), { recursive: true });
  mkdirSync(join(root, "docs/research"), { recursive: true });
  const db = openTasksDb(join(root, "state", "tasks.db"));
  const project = projectKeyOf(root);
  const index = (now = 1000) => indexDocs(db, project, root, now);
  const byDoc = (doc: string) => listTasks(db, {}).items.find((t) => t.doc === doc) as Task;
  return { root, db, project, index, byDoc, file: (rel: string) => join(root, rel) };
}

describe("parse", () => {
  test("header, title and the steps of the Steps section only, with unique keys and T-n", () => {
    const d = parseDoc(PLAN.replace("- [x] Write the migration", "- [x] Write the migration (T-7)"));
    expect(d.header).toEqual({ kind: "plan", status: "active", research: "docs/research/login-flow.md" });
    expect(d.title).toBe("Rework the login flow");
    expect(d.steps.map((s) => [s.text, s.checked, s.taskNo, s.key])).toEqual([
      ["Add the session table", false, null, "add-the-session-table"],
      ["Write the migration", true, 7, "write-the-migration"],
      ["Add the session table", false, null, "add-the-session-table-2"],
    ]);
  });
  test("patch writes (T-n) and the box; setHeaderKey replaces or adds; status words map", () => {
    const d = parseDoc(PLAN);
    const out = patchChecklist(PLAN, [{ line: d.steps[0]!.line, taskNo: 12 }, { line: d.steps[0]!.line, checked: true }]);
    expect(out).toContain("- [x] Add the session table (T-12)");
    expect(setHeaderKey(PLAN, "status", "done")).toContain("status: done\nresearch:");
    expect(parseDoc(setHeaderKey(RESEARCH, "plan", "docs/plans/x.md")).header.plan).toBe("docs/plans/x.md");
    expect(parseDoc(setHeaderKey("# T\n", "status", "open")).header.status).toBe("open");
    expect([docStatus("research", "open"), docStatus("research", "promoted"), docStatus("research", "closed"), docStatus("plan", "draft"), docStatus("plan", "active"), docStatus("plan", "dropped"), docStatus("plan", "wat")])
      .toEqual(["todo", "done", "cancelled", "backlog", "todo", "cancelled", null]);
  });
});

describe("a document card with no file path", () => {
  test("the pass logs nothing and leaves it as it is", () => {
    const s = setup();
    const card = upsertTask(s.db, { project: s.project, cwd: s.root, title: "Old notes", source: "auto", scope: `doc:${s.project}`, kind: "plan" }, "docs", 1).task;
    expect(card.extId).toBeNull();
    const lines: string[] = [];
    indexDocs(s.db, s.project, s.root, 1000, (line) => lines.push(line));
    expect(lines).toEqual([]);
    expect(getTask(s.db, card.id)).toEqual(card);
  });
});

describe("path guard", () => {
  test("allows only docs/plans and docs/research markdown; refuses ../, other dirs, symlinks", () => {
    const s = setup();
    writeFileSync(s.file("docs/plans/a.md"), PLAN);
    writeFileSync(s.file("docs/other.md"), "x");
    writeFileSync(join(s.root, "secret.md"), "x");
    symlinkSync(join(s.root, "secret.md"), s.file("docs/plans/link.md"));
    mkdirSync(join(s.root, "outside"));
    writeFileSync(join(s.root, "outside/b.md"), "x");
    symlinkSync(join(s.root, "outside"), s.file("docs/research/dir"));
    expect(guardDocPath(s.root, "docs/plans/a.md")).toBe(s.file("docs/plans/a.md"));
    for (const bad of ["docs/plans/../../secret.md", "../x.md", "docs/other.md", "docs/plans/link.md", "docs/plans/a.txt", "docs/research/dir/b.md", "docs/plans/missing.md", "/etc/passwd", "docs/plans/.hidden.md"]) {
      expect(guardDocPath(s.root, bad)).toBeNull();
    }
  });
  test("a symlinked doc file is not indexed", () => {
    const s = setup();
    writeFileSync(join(s.root, "secret.md"), RESEARCH);
    symlinkSync(join(s.root, "secret.md"), s.file("docs/research/link.md"));
    s.index();
    expect(listTasks(s.db, {}).items).toHaveLength(0);
  });
});

describe("index", () => {
  test("research and plan cards, the plan's steps as children, (T-n) written back, the plan linked under its research", () => {
    const s = setup();
    writeFileSync(s.file("docs/research/login-flow.md"), RESEARCH);
    writeFileSync(s.file("docs/plans/rework.md"), PLAN);
    expect(s.index()).toBe(2);
    const research = s.byDoc("docs/research/login-flow.md");
    const plan = s.byDoc("docs/plans/rework.md");
    expect(research).toMatchObject({ kind: "research", status: "todo", title: "How should login work?", source: "auto" });
    expect(plan).toMatchObject({ kind: "plan", status: "todo", parentId: research.id });
    const steps = listTasks(s.db, {}).items.filter((t) => t.kind === "step").sort((a, b) => a.id - b.id);
    expect(steps.map((t) => [t.title, t.status, t.parentId])).toEqual([["Add the session table", "todo", plan.id], ["Write the migration", "done", plan.id], ["Add the session table", "todo", plan.id]]);
    const text = readFileSync(s.file("docs/plans/rework.md"), "utf8");
    expect(parseDoc(text).steps.map((x) => x.taskNo)).toEqual(steps.map((t) => t.id));
    expect(listTasks(s.db, { limit: 50 }).items.find((t) => t.id === plan.id)).toMatchObject({ subtasks: 3, subtasksDone: 1 });
    // A second pass changes nothing: same rows, same file.
    s.index(2000);
    expect(listTasks(s.db, {}).items).toHaveLength(5);
    expect(readFileSync(s.file("docs/plans/rework.md"), "utf8")).toBe(text);
  });

  test("a step done on the board is ticked [x] in the file; a ticked box in the file completes its task", () => {
    const s = setup();
    writeFileSync(s.file("docs/plans/rework.md"), PLAN);
    s.index();
    const [first] = listTasks(s.db, {}).items.filter((t) => t.kind === "step").sort((a, b) => a.id - b.id);
    s.db.run("UPDATE tasks SET status = 'done', done_at = 5, updated_at = 1500 WHERE id = ?", [first!.id]);
    s.index(2000);
    expect(readFileSync(s.file("docs/plans/rework.md"), "utf8")).toContain(`- [x] Add the session table (T-${first!.id})`);
    const other = listTasks(s.db, {}).items.filter((t) => t.kind === "step").sort((a, b) => a.id - b.id)[2]!;
    const edited = readFileSync(s.file("docs/plans/rework.md"), "utf8").replace(`- [ ] Add the session table (T-${other.id})`, `- [x] Add the session table (T-${other.id})`);
    writeFileSync(s.file("docs/plans/rework.md"), edited);
    utimesSync(s.file("docs/plans/rework.md"), 9999, 9999);
    s.index(3000);
    expect(getTask(s.db, other.id)!.status).toBe("done");
  });

  const steps = (s: ReturnType<typeof setup>) => listTasks(s.db, {}).items.filter((t) => t.kind === "step").sort((a, b) => a.id - b.id);

  test("a step the board finished is not reopened by a file edit made before the [x] write-back; its [x] is written", () => {
    const s = setup();
    writeFileSync(s.file("docs/plans/rework.md"), PLAN);
    s.index();
    const first = steps(s)[0]!;
    s.db.run("UPDATE tasks SET status = 'done', done_at = 5, updated_at = 1500 WHERE id = ?", [first.id]);
    const path = s.file("docs/plans/rework.md");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nA note added by hand.\n`); // saved after the board finished it
    s.index(2000);
    expect(getTask(s.db, first.id)!.status).toBe("done");
    expect(readFileSync(path, "utf8")).toContain(`- [x] Add the session table (T-${first.id})`);
  });

  test("a [x] removed from the file after the file made the step done reopens it, unless it was saved before done_at", () => {
    const s = setup();
    writeFileSync(s.file("docs/plans/rework.md"), PLAN);
    s.index();
    const done = steps(s)[1]!; // "[x] Write the migration": done by the file
    const path = s.file("docs/plans/rework.md");
    const unticked = readFileSync(path, "utf8").replace(`- [x] Write the migration (T-${done.id})`, `- [ ] Write the migration (T-${done.id})`);
    writeFileSync(path, unticked);
    s.db.run("UPDATE tasks SET done_at = ? WHERE id = ?", [Date.now() + 60_000, done.id]); // finished after the file was saved
    s.index(2000);
    expect(getTask(s.db, done.id)!.status).toBe("done");
    expect(readFileSync(path, "utf8")).toContain(`- [x] Write the migration (T-${done.id})`);
    writeFileSync(path, unticked);
    utimesSync(path, 20_000, 20_000);
    s.db.run("UPDATE tasks SET done_at = 5 WHERE id = ?", [done.id]);
    s.index(3000);
    expect(getTask(s.db, done.id)!.status).toBe("todo");
  });

  test("a file whose mtime and size are unchanged is not read again", () => {
    const s = setup();
    const path = s.file("docs/research/q.md");
    writeFileSync(path, RESEARCH);
    utimesSync(path, 7000, 7000);
    s.index();
    writeFileSync(path, RESEARCH.replace("How should", "Howw should").replace("login work", "login wor")); // same size
    utimesSync(path, 7000, 7000);
    s.index(2000);
    expect(s.byDoc("docs/research/q.md").title).toBe("How should login work?");
    writeFileSync(path, RESEARCH.replace("open", "closed")); // another size: read again even with the same mtime
    utimesSync(path, 7000, 7000);
    s.index(3000);
    expect(s.byDoc("docs/research/q.md").status).toBe("cancelled");
  });

  test("a same-size edit within the same mtime tick of a just-indexed file is still read", () => {
    const s = setup();
    const path = s.file("docs/research/q.md");
    const tick = Math.floor(Date.now() / 1000) - 0.5; // recent, so the stat alone cannot tell an edit from no edit
    writeFileSync(path, RESEARCH);
    utimesSync(path, tick, tick);
    s.index();
    writeFileSync(path, RESEARCH.replace("How should", "Howw should").replace("login work", "login wor")); // same size
    utimesSync(path, tick, tick); // same mtime
    s.index(2000);
    expect(s.byDoc("docs/research/q.md").title).toBe("Howw should login wor?");
  });

  test("the file's status moves the card; an unchanged file does not undo a board move", () => {
    const s = setup();
    writeFileSync(s.file("docs/research/q.md"), RESEARCH);
    s.index();
    updateFields(s.db, s.byDoc("docs/research/q.md").id, { title: "renamed" }, "owner", 1);
    s.db.run("UPDATE tasks SET status = 'in_progress' WHERE doc = 'docs/research/q.md'");
    s.index(2000);
    expect(s.byDoc("docs/research/q.md").status).toBe("in_progress");
    expect(s.byDoc("docs/research/q.md").title).toBe("renamed"); // the pass was skipped: nothing changed in the file
    writeFileSync(s.file("docs/research/q.md"), RESEARCH.replace("open", "closed"));
    utimesSync(s.file("docs/research/q.md"), 9999, 9999);
    s.index(3000);
    expect(s.byDoc("docs/research/q.md").status).toBe("cancelled");
  });

  test("write-back is skipped when the file changed since it was read", () => {
    const s = setup();
    writeFileSync(s.file("docs/plans/rework.md"), PLAN);
    const mtime = Math.floor(Bun.file(s.file("docs/plans/rework.md")).lastModified);
    utimesSync(s.file("docs/plans/rework.md"), 5000, 5000); // someone saved meanwhile
    expect(writeIfUnchanged(s.file("docs/plans/rework.md"), "overwritten", mtime)).toBe(false);
    expect(readFileSync(s.file("docs/plans/rework.md"), "utf8")).toBe(PLAN);
    const cur = Math.floor(5000 * 1000);
    expect(writeIfUnchanged(s.file("docs/plans/rework.md"), "now", cur)).toBe(true);
    expect(readFileSync(s.file("docs/plans/rework.md"), "utf8")).toBe("now");
    expect(readdirSync(s.file("docs/plans"))).toEqual(["rework.md"]); // no temp file left behind
  });
});

describe("a document belongs to its task", () => {
  const doc = (status: string, head = "") => `---\nkind: plan\nstatus: ${status}\n${head}---\n# A plan\n`;
  const rig = () => {
    const s = setup();
    const task = (title: string, o: { project?: string; kind?: "request" | "plan"; parentId?: number; status?: Task["status"] } = {}) =>
      upsertTask(s.db, { project: s.project, cwd: s.root, title, source: "owner", kind: "request", status: "in_progress", ...o }, "host", 1).task;
    let tick = 10_000;
    const write = (rel: string, text: string) => {
      writeFileSync(s.file(rel), text);
      utimesSync(s.file(rel), tick, tick++); // old and distinct, so the stat alone tells an edit
    };
    const at = (rel: string) => s.byDoc(rel);
    const changes = () => s.db.query<{ n: number }, []>("SELECT total_changes() AS n").get()!.n;
    const close = (id: number, to: Task["status"], result?: "merged") => {
      const t = getTask(s.db, id)!;
      applyStep(s.db, t, { status: to, why: null, ...(result ? { result } : {}), history: [{ kind: "status", field: "status", old: t.status, new: to }] }, "owner:x", 5000);
    };
    return { ...s, task, write, at, changes, close };
  };

  test("the header beats the file name; else the first usable number at its end, not one in the middle", () => {
    const s = rig();
    const [a, b] = [s.task("a"), s.task("b")];
    s.write("docs/plans/both-t" + b.id + ".md", doc("active", `task: T-${a.id}\n`));
    s.write(`docs/plans/gone-t999-t${b.id}.md`, doc("draft"));
    s.write(`docs/plans/nav-t${a.id}-phase3.md`, doc("draft"));
    s.index();
    expect(s.at(`docs/plans/both-t${b.id}.md`)).toMatchObject({ parentId: a.id, status: "todo" });
    expect(s.at(`docs/plans/gone-t999-t${b.id}.md`)).toMatchObject({ parentId: b.id, status: "backlog" });
    expect(s.at(`docs/plans/nav-t${a.id}-phase3.md`).parentId).toBeNull();
  });

  test("no link to another project's task, a document, or the plan's own step", () => {
    const s = rig();
    const other = s.task("x", { project: "elsewhere" });
    const paper = s.task("y", { kind: "plan" });
    s.write(`docs/plans/a-t${other.id}.md`, doc("draft"));
    s.write("docs/plans/b.md", doc("draft", `task: ${paper.id}\n`));
    s.write("docs/plans/c.md", `${doc("active")}\n## Steps\n- [ ] One\n`);
    s.index();
    const step = listTasks(s.db, {}).items.find((t) => t.kind === "step")!;
    s.write("docs/plans/c.md", readFileSync(s.file("docs/plans/c.md"), "utf8").replace("status: active", `status: active\ntask: T-${step.id}`));
    s.index(2000);
    for (const rel of [`docs/plans/a-t${other.id}.md`, "docs/plans/b.md", "docs/plans/c.md"]) expect(s.at(rel).parentId).toBeNull();
    expect(getTask(s.db, step.id)!.parentId).toBe(s.at("docs/plans/c.md").id);
  });

  test("an existing card finds its task by the file name, and the next pass writes nothing", () => {
    const s = rig();
    s.write("docs/plans/late-t1.md", doc("draft"));
    s.index();
    expect(s.at("docs/plans/late-t1.md").parentId).toBeNull(); // T-1 is the card itself
    s.write("docs/plans/early-t3.md", doc("draft"));
    s.index(2000);
    const request = [s.task("a"), s.task("b")][1]!;
    expect(request.id).toBe(4);
    const late = s.task("c"); // T-5
    s.write("docs/plans/next-t5.md", doc("draft"));
    s.index(3000);
    expect(s.at("docs/plans/next-t5.md").parentId).toBe(late.id);
    expect(s.at("docs/plans/early-t3.md").parentId).toBe(3); // the file did not change
    const [before, stamp] = [s.changes(), s.at("docs/plans/early-t3.md").updatedAt];
    s.index(4000);
    expect(s.changes()).toBe(before);
    expect(s.at("docs/plans/early-t3.md").updatedAt).toBe(stamp);
  });

  test("closes with its task, Undo opens both, and a later edit does not open it", () => {
    const s = rig();
    const r = s.task("a");
    const rel = `docs/plans/p-t${r.id}.md`;
    s.write(rel, doc("draft"));
    s.index();
    s.close(r.id, "done");
    expect(s.at(rel).status).toBe("done");
    s.write(rel, doc("active", "note: edited\n"));
    s.index(6000);
    expect(s.at(rel).status).toBe("done");
    const closed = getTask(s.db, r.id)!;
    applyStep(s.db, closed, { status: "in_progress", why: null, undo: true, history: [{ kind: "status", field: "status", old: "done", new: "in_progress" }] }, "owner:x", 7000);
    expect(s.at(rel).status).toBe("backlog");
  });

  test("an open card under a long closed task closes in the first pass; the task is untouched", () => {
    const s = rig();
    const [r, merged, silent] = [s.task("a"), s.task("m"), s.task("s", { status: "done" })];
    s.close(r.id, "done");
    s.close(merged.id, "cancelled", "merged");
    const before = getTask(s.db, r.id)!;
    for (const t of [r, merged, silent]) s.write(`docs/plans/p-t${t.id}.md`, doc("draft"));
    s.index(9000);
    expect(s.at(`docs/plans/p-t${r.id}.md`).status).toBe("done");
    expect(s.at(`docs/plans/p-t${merged.id}.md`).status).toBe("backlog");
    expect(s.at(`docs/plans/p-t${silent.id}.md`).status).toBe("backlog");
    expect(getTask(s.db, r.id)).toEqual(before);
    const n = s.changes();
    s.index(9500);
    expect(s.changes()).toBe(n);
  });

  test("a card the file closed opens again when the file says so", () => {
    const s = rig();
    const born = "docs/plans/born.md";
    s.write(born, doc("done"));
    s.index();
    s.write(born, doc("active"));
    s.index(2000);
    expect(s.at(born).status).toBe("todo");
    s.write(born, doc("dropped"));
    s.index(3000);
    s.write(born, doc("active", "note: again\n"));
    s.index(4000);
    expect(s.at(born).status).toBe("todo");
  });

  test("research: works without a task, and a link stays when the header goes; a task beats research:", () => {
    const s = rig();
    s.write("docs/research/q.md", RESEARCH);
    s.write("docs/plans/a.md", doc("draft", "research: docs/research/q.md\n"));
    s.index();
    const research = s.at("docs/research/q.md");
    expect(s.at("docs/plans/a.md").parentId).toBe(research.id);
    s.write("docs/plans/a.md", doc("draft"));
    s.index(2000);
    expect(s.at("docs/plans/a.md").parentId).toBe(research.id);
    const r = s.task("a");
    s.write("docs/plans/a.md", doc("draft", `task: T-${r.id}\nresearch: docs/research/q.md\n`));
    s.index(3000);
    expect(s.at("docs/plans/a.md").parentId).toBe(r.id);
    s.write("docs/plans/a.md", doc("draft", "research: docs/research/q.md\n"));
    s.index(4000);
    expect(s.at("docs/plans/a.md").parentId).toBe(r.id);
  });

  const titled = (title: string, status = "draft", head = "") => doc(status, head).replace("# A plan", `# ${title}`);
  const reopen = (s: ReturnType<typeof rig>, id: number, undo: boolean, at: number) => {
    const t = getTask(s.db, id)!;
    applyStep(s.db, t, { status: "in_progress", why: null, undo, history: [{ kind: "status", field: "status", old: t.status, new: "in_progress" }] }, "owner:x", at);
  };

  test("the numbers in a title: whole T-n words, left to right", () => {
    expect(taskNosInTitle("Page (#557, T-12) and T-7: more")).toEqual([12, 7]);
    for (const none of ["", "Only #285", "XT-12", "PRE-T-12", "T-12abc", "t-12", "T-", "T 12"]) expect(taskNosInTitle(none)).toEqual([]);
  });

  test("an old card finds its closed task by the title without a read, closes with it, and Undo opens both", () => {
    const s = rig();
    const rel = "docs/plans/notes.md";
    s.write(rel, titled("Notes redesign (T-2)"));
    s.index();
    expect(s.at(rel)).toMatchObject({ id: 1, parentId: null });
    const r = s.task("a");
    expect(r.id).toBe(2);
    s.close(r.id, "done");
    const text = readFileSync(s.file(rel), "utf8");
    expect(s.index(6000)).toBe(0);
    expect(s.at(rel)).toMatchObject({ parentId: r.id, status: "done" });
    expect(readFileSync(s.file(rel), "utf8")).toBe(text);
    const n = s.changes();
    s.index(6500);
    expect(s.changes()).toBe(n);
    reopen(s, r.id, true, 7000);
    expect(getTask(s.db, r.id)!.status).toBe("in_progress");
    expect(s.at(rel).status).toBe("backlog");
  });

  test("a new document goes under the open task its title names and closes when that closes", () => {
    const s = rig();
    const r = s.task("a");
    s.write("docs/research/page.md", titled(`Page (#557, T-${r.id})`, "open"));
    s.index();
    expect(s.at("docs/research/page.md")).toMatchObject({ parentId: r.id, status: "todo" });
    s.close(r.id, "done");
    expect(s.at("docs/research/page.md").status).toBe("done");
  });

  test("the header and the file name beat the title, and a card with a task never moves because of it", () => {
    const s = rig();
    const [a, b] = [s.task("a"), s.task("b")];
    const [name, head] = [`docs/plans/x-t${a.id}.md`, "docs/plans/head.md"];
    s.write(name, titled(`X (T-${b.id})`));
    s.write(head, titled(`Y (T-${b.id})`, "draft", `task: T-${a.id}\n`));
    s.index();
    for (const rel of [name, head]) expect(s.at(rel).parentId).toBe(a.id);
    s.write(head, titled(`Y again (T-${b.id})`));
    s.index(2000);
    expect(s.at(head)).toMatchObject({ parentId: a.id, title: `Y again (T-${b.id})` });
  });

  test("a title's first usable number counts; a document, the own step or a foreign task never does", () => {
    const s = rig();
    const [other, paper, r] = [s.task("x", { project: "elsewhere" }), s.task("y", { kind: "plan" }), s.task("a")];
    s.write("docs/plans/two.md", titled(`Two (T-999, T-${other.id}, T-${r.id})`));
    s.write("docs/plans/paper.md", titled(`After T-${paper.id}`));
    s.write("docs/plans/own.md", `${titled("Own", "active")}\n## Steps\n- [ ] One like T-${r.id} did\n`);
    s.index();
    const step = listTasks(s.db, {}).items.find((t) => t.kind === "step")!;
    s.write("docs/plans/own.md", readFileSync(s.file("docs/plans/own.md"), "utf8").replace("# Own", `# Own (T-${step.id})`));
    s.index(2000);
    expect(s.at("docs/plans/two.md").parentId).toBe(r.id);
    for (const rel of ["docs/plans/paper.md", "docs/plans/own.md"]) expect(s.at(rel).parentId).toBeNull();
    expect(getTask(s.db, step.id)!.parentId).toBe(s.at("docs/plans/own.md").id);
  });

  test("a number cut off at the end of a long title, or in the path of a document without a title, is no link", () => {
    const s = rig();
    const tasks = Array.from({ length: 12 }, (_, i) => s.task(`t${i}`));
    const long = `${"x".repeat(195)} T-${tasks[11]!.id}`; // the card keeps "T-12" of "T-1299"
    s.write("docs/plans/long.md", titled(`${long}99`));
    s.write("docs/plans/T-3.md", "no title here\n");
    s.index();
    expect(s.at("docs/plans/long.md").title).toEndWith(" T-12");
    for (const rel of ["docs/plans/long.md", "docs/plans/T-3.md"]) expect(s.at(rel).parentId).toBeNull();
  });

  test("a card he opened again after its task closed stays open", () => {
    const s = rig();
    const r = s.task("a");
    s.write("docs/plans/again.md", titled(`Again (T-${r.id})`));
    s.index();
    s.close(r.id, "done");
    const id = s.at("docs/plans/again.md").id;
    expect(getTask(s.db, id)!.status).toBe("done");
    reopen(s, id, false, 6000);
    s.index(7000);
    expect(getTask(s.db, id)!.status).toBe("in_progress");
  });

  test("an idle pass over 300 cards stays under 50 ms", () => {
    const s = rig();
    const r = s.task("a");
    for (let i = 0; i < 300; i++) s.write(`docs/plans/p${i}${i % 2 ? `-t${r.id}` : ""}.md`, i % 4 ? doc("draft") : titled("Old (T-9999)"));
    s.index();
    s.index(2000);
    const start = performance.now();
    expect(s.index(3000)).toBe(0);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("doc verbs", () => {
  test("new creates the file from the template and its card; an existing file is a 409; bad titles are 400", () => {
    const s = setup();
    const r = docNew(s.db, { cwd: s.root, kind: "research", title: "Should we use Redis?" }, 1000, () => undefined);
    expect(r.path).toBe("docs/research/should-we-use-redis.md");
    expect(r.task).toMatchObject({ kind: "research", status: "todo", title: "Should we use Redis?" });
    expect(() => docNew(s.db, { cwd: s.root, kind: "research", title: "Should we use Redis?" }, 1000, () => undefined)).toThrow(/exists already/);
    expect(() => docNew(s.db, { cwd: s.root, kind: "plan", title: "!!!" }, 1000, () => undefined)).toThrow(/letters or digits/);
    expect(() => docNew(s.db, { cwd: s.root, kind: "memo" as "plan", title: "x y" }, 1000, () => undefined)).toThrow(/kind/);
  });

  test("new in a folder spelled another way files the card under the project the folder has", () => {
    const s = setup();
    const known = s.project.toUpperCase();
    upsertTask(s.db, { project: known, cwd: s.root.toUpperCase(), title: "x", source: "manager" }, "host", 1);
    const make = (title: string, same: boolean) => docNew(s.db, { cwd: s.root, kind: "plan", title }, 1000, () => undefined, () => same).task;
    expect(make("One", true)).toMatchObject({ project: known, scope: `doc:${known}` });
    expect(make("Two", false)).toMatchObject({ project: s.project, scope: `doc:${s.project}` });
  });

  test("promote makes the plan file and marks the research promoted; close records the reason", () => {
    const s = setup();
    const { task } = docNew(s.db, { cwd: s.root, kind: "research", title: "Pick a queue" }, 1000, () => undefined);
    const { task: plan } = docPromote(s.db, { id: task.id }, 2000, () => undefined);
    expect(plan).toMatchObject({ kind: "plan", doc: "docs/plans/pick-a-queue.md", status: "backlog", parentId: task.id });
    expect(readFileSync(s.file("docs/research/pick-a-queue.md"), "utf8")).toContain("status: promoted\nplan: docs/plans/pick-a-queue.md");
    expect(getTask(s.db, task.id)!.status).toBe("done");
    const other = docNew(s.db, { cwd: s.root, kind: "research", title: "Dead end" }, 3000, () => undefined).task;
    expect(docClose(s.db, { id: other.id, reason: "not worth it" }, 4000, () => undefined).task.status).toBe("cancelled");
    expect(parseDoc(readFileSync(s.file("docs/research/dead-end.md"), "utf8")).header).toMatchObject({ status: "closed", reason: "not worth it" });
    expect(() => docClose(s.db, { id: plan.id, reason: "x" }, 5000, () => undefined)).toThrow(/not a research/);
    expect(() => docClose(s.db, { id: other.id, reason: " " }, 5000, () => undefined)).toThrow(/reason/);
  });
});
