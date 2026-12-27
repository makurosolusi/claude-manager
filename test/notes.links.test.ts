import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBrain } from "../src/brain/brain.store.ts";
import { CliError } from "../src/cli.error.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openNotesIndex } from "../src/notes/notes.index.ts";
import { startNotes } from "../src/notes/notes.host.ts";
import { readNote } from "../src/notes/notes.store.ts";
import { NOTE_SUMMARY_MAX, type NotesVerbs } from "../src/notes/notes.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { applyStep, getTask, listHistory, upsertTask } from "../src/tasks/tasks.store.ts";
import { syncNote } from "../src/notes/notes.links.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const MEETING = "## Decisions\n- Use SQLite for the index\n\n## Action items\n- [ ] Write the parser @kambing\n- [x] Book the room\n- [ ] Send the notes\n";

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "notes-links-")));
  dirs.push(root);
  mkdirSync(join(root, "docs"), { recursive: true });
  const tasks = openTasksDb(join(root, "state", "tasks.db"));
  let clock = 1_800_000_000_000;
  const now = () => (clock += 1000);
  const logs: string[] = [];
  const host = startNotes({ log: (l) => logs.push(l), tasks, now, index: openNotesIndex({ path: join(root, "notes.db") }), everyMs: 3_600_000 });
  const call = async <V extends keyof NotesVerbs>(verb: V, args: NotesVerbs[V]["args"]): Promise<NotesVerbs[V]["result"]> =>
    await (host.handlers[verb as never] as unknown as (a: unknown, c: unknown) => unknown)(args, {}) as NotesVerbs[V]["result"];
  const project = projectKeyOf(root);
  return { root, tasks, host, call, project, logs, now };
}
const failure = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => (e instanceof CliError ? e.reason : "other"));

describe("action item to task and back", () => {
  test("a checklist line becomes a task with kind=item and doc=note:<id>#<key>, and (T-n) is written into the note", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const { task } = await s.call("notes.item.task", { id: note.id, key: "write-the-parser-kambing", cwd: s.root, by: "owner:loopback" });
    expect(task).toMatchObject({ kind: "item", doc: `note:${note.id}#write-the-parser-kambing`, source: "owner", status: "todo", title: "Write the parser @kambing" });
    const after = readNote({ project: s.project, file: note.path });
    expect(after.body).toContain(`- [ ] Write the parser @kambing (T-${task.id})`);
    const again = await s.call("notes.item.task", { id: note.id, key: "write-the-parser-kambing", cwd: s.root, by: "owner:loopback" });
    expect(again.task.id).toBe(task.id); // once only
    expect(await failure(s.call("notes.item.task", { id: note.id, key: "no-such-line", cwd: s.root, by: "o" }))).toBe("not_found");
    s.host.dispose();
  });
  test("an already ticked line makes a done task", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const { task } = await s.call("notes.item.task", { id: note.id, key: "book-the-room", cwd: s.root, by: "o" });
    expect(task.status).toBe("done");
    s.host.dispose();
  });
  test("ticking the box completes the task; clearing it reopens a task the note completed", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const { task } = await s.call("notes.item.task", { id: note.id, key: "send-the-notes", cwd: s.root, by: "o" });
    const cur = readNote({ project: s.project, file: note.path });
    await s.call("notes.update", { id: note.id, etag: cur.etag, body: cur.body.replace("- [ ] Send the notes", "- [x] Send the notes") });
    expect(getTask(s.tasks, task.id)).toMatchObject({ status: "done" });
    expect(listHistory(s.tasks, task.id).items.some((h) => h.new === "done" && h.by === "notes")).toBe(true);
    const cur2 = readNote({ project: s.project, file: note.path });
    await s.call("notes.update", { id: note.id, etag: cur2.etag, body: cur2.body.replace("- [x] Send the notes", "- [ ] Send the notes") });
    expect(getTask(s.tasks, task.id)!.status).toBe("todo");
    s.host.dispose();
  });
  test("a task finished on the board gets its box ticked by the next tick, only if the file is unchanged since it was read", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const { task } = await s.call("notes.item.task", { id: note.id, key: "send-the-notes", cwd: s.root, by: "o" });
    applyStep(s.tasks, getTask(s.tasks, task.id)!, { status: "done", why: null, history: [{ kind: "status", field: "status", old: "todo", new: "done" }] }, "owner:loopback", s.now());
    expect(s.host.tick()).toBe(1);
    const ticked = readNote({ project: s.project, file: note.path });
    expect(ticked.body).toContain(`- [x] Send the notes (T-${task.id})`);
    expect(getTask(s.tasks, task.id)!.status).toBe("done"); // not reopened by the second tick
    expect(s.host.tick()).toBe(0);
    expect(getTask(s.tasks, task.id)!.status).toBe("done");
    s.host.dispose();
  });
  test("a note edited while its box was being ticked is left alone (409 inside, logged, no overwrite)", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const { task } = await s.call("notes.item.task", { id: note.id, key: "send-the-notes", cwd: s.root, by: "o" });
    const stale = readNote({ project: s.project, file: note.path });
    await s.call("notes.update", { id: note.id, body: `${stale.body}\nan edit that must survive\n` }); // the file moves after `stale` was read
    applyStep(s.tasks, getTask(s.tasks, task.id)!, { status: "done", why: null, history: [{ kind: "status", field: "status", old: "todo", new: "done" }] }, "owner:loopback", s.now());
    expect(syncNote({ db: s.tasks, now: s.now }, { project: s.project, file: note.path }, stale, (l) => s.logs.push(l))).toBe(0);
    expect(readNote({ project: s.project, file: note.path }).body).toContain("an edit that must survive");
    expect(s.logs.join("\n")).toContain("changed while its boxes were being ticked");
    s.host.dispose();
  });
});

describe("decisions, summary, promote", () => {
  test("a decision is added to the project brain once", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Weekly", body: MEETING });
    const r = await s.call("notes.decision.brain", { id: note.id, key: "use-sqlite-for-the-index" });
    expect(r).toEqual({ added: true, text: "Use SQLite for the index" });
    expect(readBrain(s.project).sections.decisions.map((i) => i.text)).toEqual(["Use SQLite for the index"]);
    expect((await s.call("notes.decision.brain", { id: note.id, key: "use-sqlite-for-the-index" })).added).toBe(false);
    expect(await failure(s.call("notes.decision.brain", { id: note.id, key: "nope" }))).toBe("not_found");
    const g = await s.call("notes.create", { title: "Global", body: MEETING });
    expect(await failure(s.call("notes.decision.brain", { id: g.note.id, key: "use-sqlite-for-the-index" }))).toBe("invalid");
    s.host.dispose();
  });
  test("summarise returns the note text, cut at the cap", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { title: "Long", body: "word ".repeat(5000) });
    const r = await s.call("notes.summarise", { id: note.id });
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBe(NOTE_SUMMARY_MAX);
    expect(r.text.startsWith("# Long")).toBe(true);
    const short = await s.call("notes.create", { title: "Short", body: "hi" });
    expect(await s.call("notes.summarise", { id: short.note.id })).toEqual({ title: "Short", text: "# Short\n\nhi", truncated: false });
    s.host.dispose();
  });
  test("promote makes the research file and card with the note's text and a from_note line", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { project: s.project, title: "Login ideas", body: "Try passkeys first.\n" });
    const r = await s.call("notes.promote", { id: note.id, kind: "research", cwd: s.root });
    expect(r.path).toBe("docs/research/login-ideas.md");
    const text = readFileSync(join(s.root, r.path), "utf8");
    expect(text).toContain(`from_note: ${note.id}`);
    expect(text).toContain("## From note\n\nTry passkeys first.");
    expect(r.task).toMatchObject({ kind: "research", doc: r.path });
    expect(await failure(s.call("notes.promote", { id: note.id, kind: "research", cwd: s.root }))).toBe("conflict");
    s.host.dispose();
  });
  // Two spellings are one folder only on a disk that folds letter case.
  test.skipIf(!existsSync(process.cwd().toUpperCase()))("a folder spelled another way: one card for the plan, and a checklist task under the folder's project", async () => {
    const s = setup();
    const known = projectKeyOf(s.root.toUpperCase());
    upsertTask(s.tasks, { project: known, cwd: s.root.toUpperCase(), title: "x", source: "manager" }, "host", 1);
    const { note } = await s.call("notes.create", { project: s.project, title: "Login plan", body: "- [ ] Try passkeys\n" });
    const r = await s.call("notes.promote", { id: note.id, kind: "plan", cwd: s.root });
    expect(s.tasks.query("SELECT id, project FROM tasks WHERE doc = ?").all(r.path)).toEqual([{ id: r.task.id, project: known }]);
    expect(s.tasks.query("SELECT DISTINCT project FROM task_docs").all()).toEqual([{ project: known }]);
    const { task } = await s.call("notes.item.task", { id: note.id, key: "try-passkeys", cwd: s.root, by: "owner:loopback" });
    expect(task).toMatchObject({ project: known, scope: `note:${known}` });
    s.host.dispose();
  });
});

describe("the verbs", () => {
  test("create, update with If-Match, 409 on a stale etag, trash and restore, versions", async () => {
    const s = setup();
    const { note } = await s.call("notes.create", { title: "Idea", template: "idea", tags: ["Work"] });
    expect(note.tags).toEqual(["work"]);
    const u = await s.call("notes.update", { id: note.id, etag: note.etag, body: "changed" });
    expect(await failure(s.call("notes.update", { id: note.id, etag: note.etag, body: "again" }))).toBe("conflict");
    expect((await s.call("notes.get", { id: note.id })).note.body).toBe("changed");
    expect((await s.call("notes.list", { q: "changed" })).items.map((i) => i.id)).toEqual([note.id]);
    await s.call("notes.trash", { id: note.id });
    expect(await failure(s.call("notes.get", { id: note.id }))).toBe("not_found");
    expect((await s.call("notes.list", { trashed: true })).items.map((i) => i.id)).toEqual([note.id]);
    expect((await s.call("notes.restore", { id: note.id })).note.body).toBe("changed");
    expect((await s.call("notes.get", { id: note.id })).note.etag).toBe(u.note.etag);
    const v = await s.call("notes.versions", { id: note.id });
    expect(v.items).toHaveLength(1);
    expect((await s.call("notes.version.restore", { id: note.id, ts: v.items[0]!.ts })).note.body).toBe(note.body);
    expect(await failure(s.call("notes.get", { id: "../etc" }))).toBe("not_found");
    s.host.dispose();
  });
  test("with the task system off the item verbs say 503, the rest works", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "notes-off-")));
    dirs.push(root);
    const host = startNotes({ log: () => undefined, tasks: null, index: openNotesIndex({ path: join(root, "n.db") }), everyMs: 3_600_000 });
    const call = (verb: string, args: unknown) => (host.handlers as Record<string, (a: unknown, c: unknown) => unknown>)[verb]!(args, {});
    const { note } = (await call("notes.create", { title: "x", body: "- [ ] a line" })) as { note: { id: string } };
    try {
      await call("notes.item.task", { id: note.id, key: "a-line", by: "o" });
      expect.unreachable("must refuse");
    } catch (e) {
      expect((e as CliError).exitCode).toBe(503); // the host socket passes the exit code on as the HTTP status
      expect((e as CliError).message).toContain("task system is off");
    }
    host.dispose();
  });
});
