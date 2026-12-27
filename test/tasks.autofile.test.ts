import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestReader } from "../src/board/journey.host.ts";
import { openTaskCount } from "../src/host/crash.cut.ts";
import { drivableTasks } from "../src/host/drive.wake.ts";
import { autofile, AUTOFILE_QUIET_MS, HOST_FILER, hostTitle, turnEnded } from "../src/tasks/tasks.autofile.ts";
import { replyBlock } from "../src/tasks/reply.line.ts";
import { matterBlock } from "../src/tasks/matter.line.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { capture, fileRows, listInbox } from "../src/tasks/tasks.inbox.ts";
import { getTask, listHistory, listTasks } from "../src/tasks/tasks.store.ts";
import { REQUEST_NUDGE_MS } from "../src/tasks/tasks.types.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const NOW = 1_000_000_000;
const ENDED = NOW - AUTOFILE_QUIET_MS - 1;
const BY = "manager:11111111";

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tasks-autofile-"));
  dirs.push(dir);
  const path = join(dir, "tasks.db");
  const db = openTasksDb(path);
  const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
  const logs: string[] = [];
  const run = (on = db) => autofile({ db: on, host: reg, now: () => NOW, log: (l) => logs.push(l) });
  return { db, path, reg, logs, run };
}
const say = (db: ReturnType<typeof openTasksDb>, uuid: string, text: string, at = ENDED - 1000, channel: "web" | "telegram" = "web") =>
  capture(db, { managerId: MID, project: "-p", cwd: "/p", uuid, text, channel }, at).id!;
const tasksOf = (db: ReturnType<typeof openTasksDb>) => listTasks(db, { limit: 50 }).items;
const states = (db: ReturnType<typeof openTasksDb>) => db.query<{ state: string; by: string | null }, []>("SELECT state, filed_by AS by FROM task_inbox ORDER BY id").all();

describe("autofile", () => {
  test("files an unfiled request once, also after the database is opened again, and tells no manager", () => {
    const s = setup();
    say(s.db, "u1", "Please add dark mode to the settings page. It hurts my eyes.");
    turnEnded(s.db, MID, ENDED);
    s.run();
    s.run();
    s.db.close();
    const again = openTasksDb(s.path);
    s.run(again);
    const [task, ...rest] = tasksOf(again);
    expect(rest).toEqual([]);
    expect(task).toMatchObject({ title: "Please add dark mode to the settings page", source: "owner", kind: "request", status: "backlog", managerId: MID });
    expect(states(again)).toEqual([{ state: "filed", by: HOST_FILER }]);
    expect(listHistory(again, task!.id).items.some((h) => h.why === "owner request")).toBe(true);
    expect([s.reg.sent, s.reg.notes, s.reg.held, s.logs]).toEqual([[], [], [], []]);
  });

  test("titles a reply by his words, never by the quote", () => {
    const s = setup();
    say(s.db, "u1", `${replyBlock({ id: "msg_1", mine: false, at: null, text: "The export button is broken on Safari." })}add a logout button to the header`);
    turnEnded(s.db, MID, ENDED);
    s.run();
    expect(tasksOf(s.db).map((t) => t.title)).toEqual(["add a logout button to the header"]);
  });

  test("under a matter block about a done task, an order opens it again and a question does not", () => {
    const s = setup();
    say(s.db, "u1", "add a logout button to the header");
    turnEnded(s.db, MID, ENDED);
    s.run();
    const id = tasksOf(s.db)[0]!.id;
    const block = matterBlock({ task: id, name: "Logout", state: "done", left: 0, pieces: [{ id: "msg_1", mine: false, at: null, kind: "answer", text: "zebraanswer" }] });
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [id]);
    say(s.db, "u2", `${block}Why is it on the left?`, ENDED - 500);
    s.run();
    expect([states(s.db).at(-1)!.state, getTask(s.db, id)!.status]).toEqual(["question", "done"]);
    say(s.db, "u3", `${block}put it on the right side instead`, ENDED - 400);
    s.run();
    expect([states(s.db).at(-1)!.state, getTask(s.db, id)!.status, tasksOf(s.db).length]).toEqual(["merged", "todo", 1]);
  });

  /** Files `words` sent under a matter block about a request in `status`; returns [row state, request status]. */
  function underMatter(words: string, status: "done" | "todo") {
    const s = setup();
    say(s.db, "u1", "add a logout button to the header");
    turnEnded(s.db, MID, ENDED);
    s.run();
    const id = tasksOf(s.db)[0]!.id;
    const block = matterBlock({ task: id, name: "Logout", state: "done", left: 0, pieces: [{ id: "msg_1", mine: false, at: null, kind: "answer", text: "zebraanswer" }] });
    s.db.run("UPDATE tasks SET status = ? WHERE id = ?", [status, id]);
    say(s.db, "u2", `${block}${words}`, ENDED - 500);
    s.run();
    return [states(s.db).at(-1)!.state, getTask(s.db, id)!.status];
  }

  test("thanks and questions about a finished request do not open it again", () => {
    for (const words of ["sudah live?", "Thanks. Is it live?", "Makasih banyak, sudah mantap", "Udah jalan belum? Terima kasih!", "Thank you very much. Has it been released?", "Great, thanks!", "Thanks, is it live?"]) {
      expect([words, ...underMatter(words, "done")]).toEqual([words, "question", "done"]);
    }
  });

  test("an order under a finished request still opens it", () => {
    for (const words of ["Tolong ubah warnanya jadi hijau", "Makasih. Tambahkan juga tombol hapus", "Bisa tambahkan warna merah?", "Thanks, can you add a delete button?", "sudah mantap tapi geser ke kanan", "Is it live? Fix the color."]) {
      expect([words, ...underMatter(words, "done")]).toEqual([words, "merged", "todo"]);
    }
  });

  test("an open request takes the same words as before", () => {
    for (const words of ["sudah live?", "Makasih banyak, sudah mantap"]) {
      expect([words, ...underMatter(words, "todo")]).toEqual([words, "merged", "todo"]);
    }
  });

  test("leaves a running turn, rows written after the last turn, a chat without a turn, and other channels", () => {
    const s = setup();
    say(s.db, "u1", "add a logout button to the header");
    s.run(); // no turn ended yet
    expect(tasksOf(s.db)).toEqual([]);
    turnEnded(s.db, MID, ENDED);
    s.reg.workNow = () => ({ working: true });
    s.run();
    expect(tasksOf(s.db)).toEqual([]);
    s.reg.workNow = () => ({ working: false });
    say(s.db, "u2", "make the footer sticky on every page", ENDED + 1);
    s.db.run(`INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at) VALUES (?, '-p', '/p', 'peer', 'u3', 'add a search box to the list', ?)`, [MID, ENDED - 500]);
    s.run();
    expect(tasksOf(s.db).map((t) => t.title)).toEqual(["add a logout button to the header"]);
    expect(states(s.db).map((r) => r.state)).toEqual(["filed", "open", "open"]);
  });

  test("a turn that ended less than the quiet time ago files nothing", () => {
    const s = setup();
    say(s.db, "u1", "add a logout button to the header");
    turnEnded(s.db, MID, NOW - AUTOFILE_QUIET_MS + 1);
    s.run();
    expect(tasksOf(s.db)).toEqual([]);
  });

  test("a plain question becomes a question and an exact repeat a merge", () => {
    const s = setup();
    say(s.db, "u1", "Why is the build so slow today?");
    say(s.db, "u2", "add a logout button to the header", ENDED - 900);
    say(s.db, "u3", "Add a logout button to the header!", ENDED - 800);
    turnEnded(s.db, MID, ENDED);
    s.run();
    expect(states(s.db).map((r) => r.state)).toEqual(["question", "filed", "merged"]);
    expect(tasksOf(s.db)).toHaveLength(1);
  });

  test("a manager renames or merges what the host filed", () => {
    const s = setup();
    const first = say(s.db, "u1", "add a logout button to the header");
    const second = say(s.db, "u2", "people also need a way to sign out", ENDED - 900);
    turnEnded(s.db, MID, ENDED);
    s.run();
    const [a, b] = [listInbox(s.db, { state: "filed" }).find((r) => r.id === first)!, listInbox(s.db, { state: "filed" }).find((r) => r.id === second)!];
    const deps = { db: s.db, now: () => NOW };
    const renamed = fileRows(deps, { ids: [a.id], action: "task", title: "Add a sign-out button", by: BY }).task!;
    expect(renamed).toMatchObject({ id: a.taskId!, title: "Add a sign-out button", status: "todo" });
    fileRows(deps, { ids: [b.id], action: "merge", into: renamed.id, by: BY });
    expect(getTask(s.db, b.taskId!)).toMatchObject({ status: "cancelled", result: "merged" });
  });

  test("what the host filed counts for drive at once, for the suspended alert and the open turn once a manager takes it", () => {
    const s = setup();
    const row = say(s.db, "u1", "add a logout button to the header");
    turnEnded(s.db, MID, ENDED);
    s.run();
    const chat = { view: { state: "idle" as const, reason: "ready" as const, since: null, workers: 0, asks: 0 }, turnOpen: true, approvals: [] };
    const current = () => requestReader(s.db, MID, chat, NOW)(tasksOf(s.db)[0]!).current;
    expect([drivableTasks(s.db, MID).length, openTaskCount(s.db, MID), current()]).toEqual([1, 0, false]);
    fileRows({ db: s.db, now: () => NOW }, { ids: [row], action: "task", title: "Add a logout button", by: BY });
    expect([drivableTasks(s.db, MID).length, openTaskCount(s.db, MID), current()]).toEqual([1, 1, true]);
  });

  test("a database made by the older version opens and keeps its user_version", () => {
    const s = setup();
    const version = s.db.query("PRAGMA user_version").get();
    s.db.run("ALTER TABLE tasks DROP COLUMN result");
    s.db.run("DROP TABLE task_turns");
    s.db.close();
    const again = openTasksDb(s.path);
    expect(again.query("PRAGMA user_version").get()).toEqual(version);
    say(again, "u1", "add a logout button to the header");
    turnEnded(again, MID, ENDED);
    s.run(again);
    expect(tasksOf(again)).toMatchObject([{ result: null }]);
  });

  test("the title is one line from the first sentence that says something, with secrets masked", () => {
    expect(hostTitle("Hi. Deploy with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz012345 today.")).not.toContain("abcdefghijklmnop");
    expect(hostTitle("Halo.\nTambahkan tombol keluar di atas.")).toBe("Tambahkan tombol keluar di atas");
  });

  test("the host's ticker files after turnEnded and no nudge follows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tasks-autofile-"));
    dirs.push(dir);
    let clock = NOW;
    const reg = fakeReg([{ id: MID, cwd: "/p", projectKey: "-p", brainKey: "-p", transcriptPath: null }]);
    const t = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(dir, "tasks.db"), now: () => clock, everyMs: 3_600_000 });
    t.dispose();
    say(t.db!, "u1", "add a logout button to the header", clock);
    clock += 1000;
    t.turnEnded(MID);
    clock += REQUEST_NUDGE_MS;
    await t.tick();
    expect(tasksOf(t.db!)).toHaveLength(1);
    expect([reg.sent, reg.notes]).toEqual([[], []]);
  });
});
