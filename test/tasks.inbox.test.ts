import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, checkTitle, DuplicateRequest, fileRows, INBOX_ROW_KEEP_MS, listInbox,NUDGE_BACKOFF_MS, nudgeInbox, pruneInbox, renameVerb, shortName, skipsInbox, STILL_WRONG_UNSAID, tasksByMessage } from "../src/tasks/tasks.inbox.ts";
import { getTask, listHistory, listTasks, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { wishesOf } from "../src/tasks/tasks.wishes.ts";
import { REQUEST_NUDGE_MS } from "../src/tasks/tasks.types.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";
import { saveConfig } from "../src/config/config.store.ts";
import { HOST_FILER } from "../src/tasks/tasks.autofile.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const NOW = 1_000_000_000;
const BY = "manager:11111111";
const LIVE: ReadonlySet<string> = new Set([MID]);
function db() {
  const d = mkdtempSync(join(tmpdir(), "tasks-inbox-"));
  dirs.push(d);
  return openTasksDb(join(d, "tasks.db"));
}
const cap = (d: ReturnType<typeof db>, uuid: string, text: string, at = NOW) =>
  capture(d, { managerId: MID, project: "-p", cwd: "/p", uuid, text, channel: "web" }, at);
const fileTask = (d: ReturnType<typeof db>, ids: number[], title: string, force = false) => fileRows({ db: d, now: () => NOW }, { ids, action: "task", title, force, by: BY });

describe("tasks.rename by a manager", () => {
  const MANAGER = `manager:${MID}`;
  const make = (d: ReturnType<typeof db>, o: { project?: string; source?: "owner" | "manager"; by?: string }) =>
    upsertTask(d, { project: o.project ?? "-p", cwd: "/p", title: "Add dark mode to settings", source: o.source ?? "owner" }, o.by ?? MANAGER, NOW).task.id;
  const rename = (d: ReturnType<typeof db>, id: number, by = MANAGER) =>
    renameVerb({ db: d, host: { list: () => [{ id: MID, projectKey: "-p" }] as never }, now: () => NOW }, { id, title: "Tambah mode gelap di pengaturan", label: "Mode gelap", by });
  const titleOf = (d: ReturnType<typeof db>, id: number) => getTask(d, id)!.title;

  test("renames its own project's request and keeps the old title in history with its name", () => {
    const d = db();
    const id = make(d, {});
    expect(rename(d, id).task.title).toBe("Tambah mode gelap di pengaturan");
    expect(listHistory(d, id).items.find((h) => h.field === "title")).toMatchObject({ by: MANAGER, old: "Add dark mode to settings", new: "Tambah mode gelap di pengaturan" });
  });

  test("refuses another project's request, a task that is no request, and an unknown manager", () => {
    const d = db();
    const other = make(d, { project: "-other" });
    const own = make(d, { source: "manager" });
    expect(() => rename(d, other)).toThrow(/belongs to another project/);
    expect(() => rename(d, own)).toThrow(/no request/);
    expect(() => rename(d, other, "manager:someone-else")).toThrow(/only a manager the host runs/);
    expect(titleOf(d, other)).toBe("Add dark mode to settings");
    expect(titleOf(d, own)).toBe("Add dark mode to settings");
  });

  test("a title a manager filed through `app change` is not taken as typed by the owner", () => {
    const d = db();
    const id = make(d, { by: `owner:${MANAGER}` });
    expect(rename(d, id).task.title).toBe("Tambah mode gelap di pengaturan");
  });

  test("never overwrites a title the owner typed, when adding it or by renaming", () => {
    const d = db();
    const added = make(d, { by: "owner:loopback" });
    expect(() => rename(d, added)).toThrow(/a title the owner typed/);
    const filed = make(d, {});
    rename(d, filed, "owner:loopback");
    expect(() => rename(d, filed)).toThrow(/a title the owner typed/);
  });
});

describe("request label", () => {
  const labelOf = (d: ReturnType<typeof db>, id: number) => d.query<{ label: string | null }, [number]>("SELECT label FROM tasks WHERE id = ?").get(id)!.label;
  const file = (d: ReturnType<typeof db>, uuid: string, extra: { action: "task" | "merge"; title?: string; into?: number; label?: string }) =>
    fileRows({ db: d, now: () => NOW }, { ids: [cap(d, uuid, `${uuid}: add dark mode to the settings page`).id!], by: BY, ...extra }).task!;

  test("a database without the column opens and keeps its rows, without a version bump", () => {
    const d = db();
    const id = upsertTask(d, { project: "-p", cwd: "/p", title: "Old task here", source: "manager" }, BY, NOW).task.id;
    d.run("ALTER TABLE tasks DROP COLUMN label");
    d.close();
    const again = openTasksDb(d.filename);
    expect(labelOf(again, id)).toBeNull();
    expect(again.query("PRAGMA user_version").get()).toEqual({ user_version: 2 });
  });

  test("a new request keeps its label on one line, cut at a word to 24 characters", () => {
    const d = db();
    const t = file(d, "u1", { action: "task", title: "Add dark mode to the settings page", label: "  Mode gelap\nhalaman pengaturan aplikasi " });
    expect(labelOf(d, t.id)).toBe("Mode gelap halaman");
    expect(shortName("a".repeat(30))).toBe("a".repeat(24));
  });

  test("a merge fills the label only when it is empty", () => {
    const d = db();
    const t = file(d, "u1", { action: "task", title: "Add dark mode to the settings page" });
    expect(labelOf(d, t.id)).toBeNull();
    file(d, "u2", { action: "merge", into: t.id, label: "Mode gelap" });
    expect(labelOf(d, t.id)).toBe("Mode gelap");
    file(d, "u3", { action: "merge", into: t.id, label: "Nama lain" });
    expect(labelOf(d, t.id)).toBe("Mode gelap");
  });
});

describe("capture", () => {
  test("skip rules: question flag, leading ?, slash command, short acknowledgement, empty", () => {
    expect(skipsInbox("fix the login page", true)).toBe(true);
    expect(skipsInbox("? why is the build red")).toBe(true);
    expect(skipsInbox("/model opus")).toBe(true);
    expect(skipsInbox("ok")).toBe(true);
    expect(skipsInbox("Oke, lanjut!")).toBe(true);
    expect(skipsInbox("thanks makasih")).toBe(true);
    expect(skipsInbox("   ")).toBe(true);
    expect(skipsInbox("ok please add dark mode to the settings page")).toBe(false);
    expect(skipsInbox("tambah halaman login")).toBe(false);
  });

  test("a reply is judged by his words, not by the quote", () => {
    const block = replyBlock({ id: "msg_1", mine: false, at: null, text: "shall I add dark mode to the settings page?" });
    expect(skipsInbox(`${block}ok`)).toBe(true);
    expect(skipsInbox(`${block}? which page`)).toBe(true);
    expect(skipsInbox(`${block}add it to the header too`)).toBe(false);
  });

  test("a message is stored once per uuid; a skipped one is not stored", () => {
    const d = db();
    const a = cap(d, "u1", "add dark mode to the settings page");
    expect(a).toEqual({ captured: true, id: 1 });
    expect(cap(d, "u1", "add dark mode to the settings page")).toEqual({ captured: false });
    expect(cap(d, "u2", "ok")).toEqual({ captured: false });
    expect(listInbox(d, {})).toHaveLength(1);
    expect(listInbox(d, { managerId: "other" })).toHaveLength(0);
  });
});

describe("file", () => {
  test("a new task reports its manager and title once; a question does not", () => {
    const d = db();
    const seen: [string, string][] = [];
    const deps = { db: d, now: () => NOW, onFiled: (id: string, t: string) => void seen.push([id, t]) };
    cap(d, "u1", "add dark mode to the settings page please");
    cap(d, "u2", "what is the state of the build?");
    fileRows(deps, { ids: [2], action: "question", answer: "green", by: BY });
    expect(seen).toEqual([]);
    fileRows(deps, { ids: [1], action: "task", title: "Add dark mode to the settings page", by: BY });
    expect(seen).toEqual([[MID, "Add dark mode to the settings page"]]);
  });

  test("a new task: request kind, linked to the row, idempotent id, row closed", () => {
    const d = db();
    cap(d, "u1", "add dark mode to the settings page please");
    const r = fileTask(d, [1], "Add dark mode to the settings page");
    expect(r.state).toBe("filed");
    expect(r.task).toMatchObject({ kind: "request", source: "owner", extId: "req:1", status: "todo", managerId: MID, project: "-p" });
    expect(listInbox(d, {})).toHaveLength(0);
    expect(listInbox(d, { state: "filed" })[0]).toMatchObject({ taskId: r.task!.id, filedBy: BY });
    expect(() => fileTask(d, [1], "Add dark mode to the settings page")).toThrow(/filed already/);
  });

  test("a new task keeps the owner's own words as its first comment", () => {
    const d = db();
    cap(d, "u1", "add dark mode to the settings page please");
    const { task } = fileTask(d, [1], "Settings dark mode");
    expect(listHistory(d, task!.id).items.map((h) => [h.kind, h.new])).toEqual([["comment", "add dark mode to the settings page please"], ["created", "todo"]]);
  });

  const discussed = (task: number, words: string) =>
    `${matterBlock({ task, name: "Dark mode", state: "done", left: 0, pieces: [{ id: "msg_1", mine: false, at: null, kind: "answer", text: `zebraanswer ${"x".repeat(3000)}` }] })}${words}`;
  const doneTask = (d: ReturnType<typeof db>) => {
    const { task } = upsertTask(d, { project: "-p", cwd: "/p", title: "Add dark mode to settings", source: "owner" }, BY, NOW);
    d.run("UPDATE tasks SET status = 'done' WHERE id = ?", [task.id]);
    return task.id;
  };

  test("the row of a message with a matter block keeps his words, never the quoted ones", () => {
    const d = db();
    cap(d, "u1", discussed(1, "also darken the sidebar"));
    const [row] = listInbox(d, {});
    expect(row!.text).toContain("[Discussing again T-1 (done)");
    expect(row!.text).toContain("> …");
    expect(row!.text).toContain("also darken the sidebar");
    expect(row!.text).not.toContain("zebraanswer");
  });

  test("a new order under a block about a done task is merged into it and opens it again", () => {
    const d = db();
    const id = doneTask(d);
    cap(d, "u1", discussed(id, "also darken the sidebar"));
    const r = fileRows({ db: d, now: () => NOW }, { ids: [1], action: "merge", into: id, by: BY });
    expect(r).toMatchObject({ state: "merged", task: { id, status: "todo" } });
    expect(listHistory(d, id).items.find((h) => h.kind === "status")).toMatchObject({ old: "done", new: "todo", ref: "decide:reopen" });
  });

  test("a plain reply about a done task is not merged into it", () => {
    const d = db();
    const id = doneTask(d);
    cap(d, "u1", `${replyBlock({ id: "msg_1", mine: false, at: null, task: id, text: "done" })}also darken the sidebar`);
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [1], action: "merge", into: id, by: BY })).toThrow(`T-${id} is done`);
    expect(getTask(d, id)!.status).toBe("done");
  });

  test("merge refuses a task of another project", () => {
    const d = db();
    const { task } = upsertTask(d, { project: "-other", cwd: "/o", title: "Ship the release notes", source: "manager" }, BY, NOW);
    cap(d, "u1", "also mention the login in the notes");
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [1], action: "merge", into: task.id, by: BY })).toThrow(/another project/);
    expect(listInbox(d, {})).toHaveLength(1);
  });

  test("a duplicate of an open task is a 409 carrying that task; force files it anyway", () => {
    const d = db();
    const { task } = upsertTask(d, { project: "-p", cwd: "/p", title: "Add dark mode to settings", source: "manager" }, BY, NOW);
    cap(d, "u1", "add dark mode to settings now");
    let err: unknown;
    try { fileTask(d, [1], "Add dark mode to settings"); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(DuplicateRequest);
    expect((err as DuplicateRequest).existing.id).toBe(task.id);
    expect((err as DuplicateRequest).reason).toBe("conflict");
    expect((err as DuplicateRequest).message).toContain(`T-${task.id}`);
    expect(listInbox(d, {})).toHaveLength(1);
    expect(fileTask(d, [1], "Add dark mode to settings", true).task!.id).not.toBe(task.id);
  });

  test("fragment and too-short titles are rejected", () => {
    expect(() => checkTitle("do it after the release.")).toThrow(/stand alone/);
    expect(() => checkTitle("fix it")).toThrow(/characters/);
    expect(() => checkTitle("Ship the release soonish ok now".repeat(5))).toThrow(/characters/);
    expect(() => checkTitle("Rotatethesigningkeynow")).toThrow(/words/);
    expect(checkTitle("  Rotate the\nsigning key ")).toBe("Rotate the signing key");
    const d = db();
    cap(d, "u1", "do it after the release.");
    expect(() => fileTask(d, [1], "do it after the release.")).toThrow(/stand alone/);
    expect(listInbox(d, {})).toHaveLength(1);
  });

  test("merge adds the text as a comment of an open task; a done task refuses", () => {
    const d = db();
    const { task } = upsertTask(d, { project: "-p", cwd: "/p", title: "Ship the release notes", source: "manager" }, BY, NOW);
    cap(d, "u1", "also mention the new login in the notes");
    const r = fileRows({ db: d, now: () => NOW }, { ids: [1], action: "merge", into: task.id, by: BY });
    expect(r.state).toBe("merged");
    expect(listHistory(d, task.id).items[0]).toMatchObject({ kind: "comment", new: "also mention the new login in the notes" });
    expect(listInbox(d, { state: "merged" })[0]!.taskId).toBe(task.id);
    d.run("UPDATE tasks SET status = 'done' WHERE id = ?", [task.id]);
    cap(d, "u2", "and one more note for the release");
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [2], action: "merge", into: task.id, by: BY })).toThrow(/is done/);
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [2], action: "merge", into: 999, by: BY })).toThrow(/no task T-999/);
  });

  test("question and drop close the row without a task", () => {
    const d = db();
    cap(d, "u1", "what is the status of the deploy?");
    cap(d, "u2", "never mind that older request");
    expect(fileRows({ db: d, now: () => NOW }, { ids: [1], action: "question", answer: "it is out", by: BY })).toEqual({ state: "question", task: null });
    expect(fileRows({ db: d, now: () => NOW }, { ids: [2], action: "drop", by: BY }).state).toBe("dropped");
    expect(listTasks(d, {}).items).toHaveLength(0);
    expect(listInbox(d, {})).toHaveLength(0);
  });

  test("bad ids are 400/404", () => {
    const d = db();
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [], action: "drop", by: BY })).toThrow(/1-10/);
    expect(() => fileRows({ db: d, now: () => NOW }, { ids: [5], action: "drop", by: BY })).toThrow(/no such inbox row/);
  });
});

describe("file: wishes and answers", () => {
  const wishesIn = (d: ReturnType<typeof db>, id: number) => wishesOf(d, id).map((w) => [w.n, w.text, w.state]);
  const file = (d: ReturnType<typeof db>, text: string, a: Partial<Parameters<typeof fileRows>[1]> & { action: "task" | "merge" | "question" }) =>
    fileRows({ db: d, now: () => NOW }, { ids: [cap(d, crypto.randomUUID(), text).id!], by: BY, ...a });
  const request = (d: ReturnType<typeof db>, wishes?: string[]) =>
    file(d, "add a report page please", { action: "task", title: "Add a report page", ...(wishes ? { wishes } : {}) }).task!.id;

  test("a new task keeps its wishes; a bad list makes no task", () => {
    const d = db();
    expect(() => file(d, "add dark mode and bigger text", { action: "task", title: "Add dark mode and bigger text", wishes: [] })).toThrow(/1 to 12 lines/);
    expect(listTasks(d, {}).items).toHaveLength(0);
    const id = request(d, ["Dark mode", "Bigger text"]);
    expect(wishesIn(d, id)).toEqual([[1, "Dark mode", "open"], [2, "Bigger text", "open"]]);
  });

  test("the first wishes merged into a request put its title before them; later ones go on", () => {
    const d = db();
    const id = request(d);
    file(d, "also an export", { action: "merge", into: id, wishes: ["Export"] });
    file(d, "and printing of it", { action: "merge", into: id, wishes: ["Print"] });
    expect(wishesIn(d, id)).toEqual([[1, "Add a report page", "open"], [2, "Export", "open"], [3, "Print", "open"]]);
  });

  test("a merge without wishes adds his words to a list, and nothing without one or without words", () => {
    const d = db();
    const bare = request(d);
    file(d, "make the report printable too", { action: "merge", into: bare });
    expect(wishesIn(d, bare)).toEqual([]);
    const listed = file(d, "add a settings page please", { action: "task", title: "Add a settings page now", force: true, wishes: ["Settings page"] }).task!.id;
    file(d, `make it\nprintable ${"x".repeat(300)}`, { action: "merge", into: listed });
    // Capture skips pictures without words, so such a row is put there by hand.
    const pictures = d.query<{ id: number }, [string, number]>("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES (?,'-p','/p','web','u-pic','[Image 1] [Gambar 2]',?) RETURNING id").get(MID, NOW)!.id;
    fileRows({ db: d, now: () => NOW }, { ids: [pictures], action: "merge", into: listed, by: BY });
    expect(wishesIn(d, listed).map((w) => w[0])).toEqual([1, 2]);
    expect(wishesOf(d, listed)[1]!.text).toStartWith("make it printable");
    expect(wishesOf(d, listed)[1]!.text.length).toBe(160);
  });

  test("a row the app filed and a manager files again takes wishes the same way", () => {
    const d = db();
    const row = cap(d, "u1", "add dark mode to the settings page").id!;
    const id = fileRows({ db: d, now: () => NOW }, { ids: [row], action: "task", title: "Add dark mode to settings", by: HOST_FILER }).task!.id;
    fileRows({ db: d, now: () => NOW }, { ids: [row], action: "task", title: "Dark theme for the settings", wishes: ["Dark theme"], by: BY });
    expect(wishesIn(d, id)).toEqual([[1, "Dark theme", "open"]]);
  });

  test("a manager may not call an order a question, unless it forces it, and must give the answer", () => {
    const d = db();
    const order = "Fix the header. Is it slow?";
    expect(() => file(d, order, { action: "question" })).toThrow("file it as a task, or merge it");
    expect(() => file(d, order, { action: "question", answer: "No" })).toThrow("file it as a task, or merge it");
    expect(() => file(d, "why is the build red?", { action: "question" })).toThrow("give `answer`");
    expect(() => file(d, "why is the build red now?", { action: "question", answer: "x".repeat(301) })).toThrow("give `answer`");
    expect(listInbox(d, { state: "question" })).toHaveLength(0);
    file(d, "Fix the footer. Is it slow?", { action: "question", answer: "No,\nit is fine", force: true });
    file(d, "what is the state of the build?", { action: "question", answer: "green" });
    file(d, "where is the export button?", { action: "question", by: "owner:loopback" });
    file(d, "where is the import button?", { action: "question", by: HOST_FILER });
    expect(d.query("SELECT answer FROM task_inbox WHERE state = 'question' ORDER BY id").all()).toEqual(
      [{ answer: "No, it is fine" }, { answer: "green" }, { answer: null }, { answer: null }]);
  });
});

describe("nudge and prune", () => {
  test("an unfiled row is nudged once, after REQUEST_NUDGE_MS; a filed row never", async () => {
    const d = db();
    const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
    cap(d, "u1", "add dark mode to the settings page", NOW);
    cap(d, "u2", "rename the export button to Download", NOW);
    fileRows({ db: d, now: () => NOW }, { ids: [2], action: "drop", by: BY });
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS - 1, () => undefined);
    expect(reg.notes).toHaveLength(0);
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS, () => undefined);
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS * 3, () => undefined);
    expect(reg.notes).toHaveLength(1);
    expect(reg.notes[0]!.text).toContain("#1: add dark mode");
    expect(reg.notes[0]!.text).not.toContain("rename the export");
  });

  test("a failed note is logged and retried; a removed manager is skipped", async () => {
    const d = db();
    const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
    cap(d, "u1", "add dark mode to the settings page", NOW);
    const logs: string[] = [];
    const ok = reg.workerControl;
    reg.workerControl = () => ({ workers: { brief: () => null }, note: async () => { throw new Error("busy"); } });
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS, (l) => logs.push(l));
    expect(logs[0]).toContain("busy");
    reg.workerControl = ok;
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS + NUDGE_BACKOFF_MS[0]! - 1, () => undefined);
    expect(reg.notes).toHaveLength(0); // still backing off
    await nudgeInbox(d, reg, LIVE, NOW + REQUEST_NUDGE_MS + NUDGE_BACKOFF_MS[0]!, () => undefined);
    expect(reg.notes).toHaveLength(1);
    cap(d, "u2", "another request for the gone manager", NOW);
    await nudgeInbox(d, reg, new Set(), NOW + REQUEST_NUDGE_MS, () => undefined);
    expect(reg.notes).toHaveLength(1);
  });

  test("a failing manager is retried after 10 s, then 1 min, then 5 min, not every tick", async () => {
    const d = db();
    const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
    cap(d, "u1", "add dark mode to the settings page", NOW);
    let tries = 0;
    reg.workerControl = () => ({ workers: { brief: () => null }, note: async () => { tries++; throw new Error("busy"); } });
    let t = NOW + REQUEST_NUDGE_MS;
    for (const wait of [...NUDGE_BACKOFF_MS, NUDGE_BACKOFF_MS[2]!]) {
      const before = tries;
      await nudgeInbox(d, reg, LIVE, t, () => undefined);
      expect(tries).toBe(before + 1);
      await nudgeInbox(d, reg, LIVE, t + wait - 1, () => undefined);
      expect(tries).toBe(before + 1);
      t += wait;
    }
  });

  test("tasksByMessage returns the filed task with its run commits; open, unknown and bad input are handled", () => {
    const d = db();
    cap(d, "u1", "add dark mode to the settings page", NOW);
    cap(d, "u2", "rename the export button to Download", NOW);
    const { task } = fileTask(d, [1], "Add dark mode to settings");
    const evidence = { label: "r", status: null, need: "none" as const, commits: ["abc123", "def456"], files: [] };
    upsertRun(d, { managerId: MID, runKey: "tu1", taskId: task!.id, agentId: null, name: "coder", role: "coder", model: null, wstatus: "done", link: "explicit", rid: null, startedAt: NOW, evidence });
    expect(tasksByMessage(d, ["u1", "u2", "nope"])).toEqual([{ uuid: "u1", taskId: task!.id, status: "todo", commits: ["abc123", "def456"] }]);
    expect(tasksByMessage(d, [])).toEqual([]);
    expect(() => tasksByMessage(d, Array.from({ length: 201 }, (_, i) => `u${i}`))).toThrow("at most 200");
    expect(() => tasksByMessage(d, [1])).toThrow("uuids must be");
  });

  test("prune keeps rows for a year, past the habits window, then removes them, logging an unfiled one", () => {
    const d = db();
    cap(d, "u1", "add dark mode to the settings page", NOW);
    cap(d, "u2", "rename the export button to Download", NOW);
    fileRows({ db: d, now: () => NOW }, { ids: [2], action: "drop", by: BY });
    const logs: string[] = [];
    expect(pruneInbox(d, NOW + 31 * 86_400_000, (l) => logs.push(l))).toBe(0);
    expect(pruneInbox(d, NOW + INBOX_ROW_KEEP_MS - 1, (l) => logs.push(l))).toBe(0);
    expect(pruneInbox(d, NOW + INBOX_ROW_KEEP_MS + 1, (l) => logs.push(l))).toBe(2);
    expect(listInbox(d, {})).toHaveLength(0);
    expect(logs).toEqual(["tasks: pruned 1 unfiled inbox row(s) older than 365 days"]);
  });
});

describe("the planned minutes of a request", () => {
  const file = (d: ReturnType<typeof db>, id: number, o: { action: "task" | "merge"; into?: number; minutes?: number; title?: string }) =>
    fileRows({ db: d, now: () => NOW }, { ids: [id], force: true, by: BY, ...o });
  const planned = (d: ReturnType<typeof db>, id: number) => getTask(d, id)!.estMin;

  test("stored when filed, absent from an older tool, and stored when the app's own filing is renamed", () => {
    const d = db();
    cap(d, "u1", "rename the button please");
    cap(d, "u2", "make the page dark please");
    expect(file(d, 1, { action: "task", title: "Rename the button", minutes: 15 }).task!.estMin).toBe(15);
    const { id } = fileRows({ db: d, now: () => NOW }, { ids: [2], action: "task", title: "Make the page dark", by: HOST_FILER }).task!;
    expect(planned(d, id)).toBeNull();
    file(d, 2, { action: "task", title: "Dark theme for the page", minutes: 40 });
    expect(planned(d, id)).toBe(40);
  });

  test("a merge gives the new total, also through a step; without minutes the plan stays", () => {
    const d = db();
    for (const [i, words] of ["rename the button please", "and make it blue", "and make it round", "and make it big"].entries()) cap(d, `u${i}`, words);
    const top = file(d, 1, { action: "task", title: "Rename the button", minutes: 15 }).task!.id;
    const step = upsertTask(d, { project: "-p", cwd: "/p", managerId: MID, title: "Paint it", source: "manager", parentId: top }, BY, NOW).task.id;
    file(d, 2, { action: "merge", into: top, minutes: 45 });
    expect(planned(d, top)).toBe(45);
    file(d, 3, { action: "merge", into: step, minutes: 150 });
    expect([planned(d, top), planned(d, step)]).toEqual([150, null]);
    file(d, 4, { action: "merge", into: top });
    expect(planned(d, top)).toBe(150);
  });

  test("a bad number is refused and nothing is filed", () => {
    const d = db();
    cap(d, "u1", "rename the button please");
    for (const minutes of [0, 2.5, -1, 10_001, Number.NaN, "15" as never]) expect(() => file(d, 1, { action: "task", title: "Rename the button", minutes })).toThrow(/minutes is required/);
    expect(listTasks(d, {}).items).toEqual([]);
    expect(d.query("SELECT state FROM task_inbox").all()).toEqual([{ state: "open" }]);
  });
});

describe("refiling a title the owner typed", () => {
  const typed = "Make the settings page dark";
  function renamedByOwner() {
    const d = db();
    cap(d, "u1", "add dark mode to the settings page", NOW);
    const id = fileRows({ db: d, now: () => NOW }, { ids: [1], action: "task", title: "Add dark mode to settings", by: HOST_FILER }).task!.id;
    renameVerb({ db: d, host: fakeReg([]), now: () => NOW }, { id, title: typed, by: "owner:loopback" });
    const refile = (by: string) => fileRows({ db: d, now: () => NOW }, { ids: [1], action: "task", title: "Dark theme for the settings", label: "Dark theme", priority: 1, by });
    return { d, id, refile };
  }

  test("a manager keeps it and still sets status, label and priority", () => {
    for (const by of [BY, `owner:${BY}`]) {
      const s = renamedByOwner();
      s.d.run("UPDATE tasks SET status = 'backlog' WHERE id = ?", [s.id]);
      const res = s.refile(by);
      expect(res).toMatchObject({ state: "filed", label: "Dark theme", kept: true });
      expect(res.task).toMatchObject({ title: typed, status: "todo", priority: 1 });
    }
  });

  test("the owner replaces it", () => {
    expect(renamedByOwner().refile("owner:loopback").task!.title).toBe("Dark theme for the settings");
  });
});

describe("stillWrong: the manager says whether finished work still fails", () => {
  const MANAGER = `manager:${MID}`;
  /** A request with a step; `worked` gives the step a round of `role` that ended before the next message. */
  function request(o: { worked?: boolean; role?: string; endedAt?: number } = {}) {
    const d = db();
    const top = upsertTask(d, { project: "-p", cwd: "/p", title: "Upload a file to the page", source: "owner" }, MANAGER, NOW - 100).task.id;
    const step = upsertTask(d, { project: "-p", cwd: "/p", title: "Draw the upload", parentId: top, source: "owner" }, MANAGER, NOW - 100).task.id;
    if (o.worked !== false) {
      upsertRun(d, { managerId: MID, runKey: "run", taskId: step, agentId: null, name: null, role: o.role ?? "coder", model: "opus", wstatus: "done", link: "explicit", rid: null, startedAt: NOW - 50 });
      d.run("UPDATE task_runs SET ended_at = ? WHERE run_key = 'run'", [o.endedAt ?? NOW - 10]);
    }
    const id = cap(d, "u1", "layarnya tetap putih").id!;
    return { d, top, id };
  }
  const merge = (r: ReturnType<typeof request>, extra: { stillWrong?: unknown; by?: string } = {}) =>
    fileRows({ db: r.d, now: () => NOW }, { ids: [r.id], action: "merge", into: r.top, by: MANAGER, ...extra } as Parameters<typeof fileRows>[1]);
  const stored = (r: ReturnType<typeof request>) => r.d.query<{ state: string; w: number | null }, [number]>("SELECT state, still_wrong AS w FROM task_inbox WHERE id = ?").get(r.id)!;
  const comment = (r: ReturnType<typeof request>) => listHistory(r.d, r.top).items.find((h) => h.kind === "comment")?.why;

  test("a merge after ended work without it is refused: the row stays open, no history", () => {
    const r = request();
    const before = listHistory(r.d, r.top).items.length;
    let code: string | undefined;
    try {
      merge(r);
    } catch (err) {
      code = (err as { code?: string }).code;
    }
    expect(code).toBe(STILL_WRONG_UNSAID);
    expect(stored(r)).toEqual({ state: "open", w: null });
    expect(listHistory(r.d, r.top).items).toHaveLength(before);
  });

  test.each([[true, 1, "owner request merged: still wrong"], [false, 0, "owner request merged"]] as const)("%p is stored as %p", (stillWrong, w, why) => {
    const r = request();
    merge(r, { stillWrong });
    expect(stored(r)).toEqual({ state: "merged", w });
    expect(comment(r)).toBe(why);
  });

  test("not asked when nothing had ended, work ended after the message, the round was no work, or he files himself", () => {
    for (const r of [request({ worked: false }), request({ endedAt: NOW + 10 }), request({ role: "reviewer" })]) {
      merge(r);
      expect(stored(r)).toEqual({ state: "merged", w: null });
    }
    const own = request();
    merge(own, { by: "owner:loopback" });
    expect(stored(own)).toEqual({ state: "merged", w: null });
  });

  test("a task or a question does not ask", () => {
    const r = request();
    fileRows({ db: r.d, now: () => NOW }, { ids: [r.id], action: "task", title: "Show an error while uploading", force: true, by: MANAGER });
    expect(stored(r)).toEqual({ state: "filed", w: null });
    const q = request();
    fileRows({ db: q.d, now: () => NOW }, { ids: [q.id], action: "question", answer: "Yes.", force: true, by: MANAGER });
    expect(stored(q).state).toBe("question");
  });

  test("anything but true or false is refused", () => {
    const r = request();
    expect(() => merge(r, { stillWrong: "yes" })).toThrow("stillWrong must be true or false");
    expect(stored(r).state).toBe("open");
  });

  test("a row the app filed, refiled as a merge: asked, then stored", () => {
    const r = request();
    r.d.run("UPDATE task_inbox SET state = 'filed', task_id = ?, filed_by = ? WHERE id = ?", [r.top, HOST_FILER, r.id]);
    expect(() => merge(r)).toThrow("Say with stillWrong");
    merge(r, { stillWrong: true });
    expect(stored(r)).toEqual({ state: "filed", w: 1 });
  });

  /** Puts the row back as one the app filed, the only kind that can be filed again. */
  const byApp = (r: ReturnType<typeof request>) => r.d.run("UPDATE task_inbox SET state = 'filed', task_id = ?, filed_by = ? WHERE id = ?", [r.top, HOST_FILER, r.id]);

  test("a refile that says nothing keeps what was said before", () => {
    const r = request();
    merge(r, { stillWrong: true });
    byApp(r);
    fileRows({ db: r.d, now: () => NOW }, { ids: [r.id], action: "task", title: "Show an error while uploading", by: MANAGER });
    expect(stored(r)).toEqual({ state: "filed", w: 1 });
  });

  test("a stated value replaces the earlier one, both ways", () => {
    const r = request();
    byApp(r);
    merge(r, { stillWrong: false });
    expect(stored(r).w).toBe(0);
    byApp(r);
    merge(r, { stillWrong: true });
    expect(stored(r).w).toBe(1);
  });
});

describe("visible: hidden projects", () => {
  useTempHome();

  test("the inbox leaves them out only when asked", async () => {
    await saveConfig({ ...baseConfig(), hiddenProjects: ["/q"] });
    const d = db();
    cap(d, "u1", "add dark mode to the settings page", NOW);
    capture(d, { managerId: MID, project: "-q", cwd: "/q", uuid: "u2", text: "rename the export button to Download", channel: "web" }, NOW);
    expect(listInbox(d, { visible: true }).map((r) => r.project)).toEqual(["-p"]);
    expect(listInbox(d, {})).toHaveLength(2);
  });
});
