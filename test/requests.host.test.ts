import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { deleteImages } from "../src/attachments/attachments.delete.ts";
import { putBlob, recordRows } from "../src/attachments/attachments.store.ts";
import { startBoard, type BoardReg } from "../src/board/board.host.ts";
import type { Board } from "../src/board/board.types.ts";
import { PAGE_ROWS_MIN, YOUR_CHECK_MS } from "../src/board/requests.host.ts";
import { mainAction } from "../src/web/lib/requests.smart.ts";
import { stateWord } from "../src/web/lib/requests.words.ts";
import { applyConfig } from "../src/config/config.apply.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { hiddenBuild } from "../src/projects/projects.hidden.ts";
import { endTrial, saveNote, skipNote, tryWay } from "../src/rethink/rethink.store.ts";
import type { Note } from "../src/rethink/rethink.types.ts";
import { makeTasksModule } from "../src/server/tasks.api.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { stripPointing } from "../src/tasks/pointing.line.ts";
import type { RequestDetail, RequestRow, RequestsPage } from "../src/tasks/requests.types.ts";
import { addQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows, pruneInbox } from "../src/tasks/tasks.inbox.ts";
import { addHistory, listTasks, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import { wishesOf } from "../src/tasks/tasks.wishes.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const LIVE = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const GONE = "bbbbbbbb-0000-4000-8000-000000000002"; // test-only
const P = "-p";
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-20T12:00:00Z"); // test-only
const LINE = '[Owner is pointing at: button "Save" on /settings (ref button:Save)]';
const at = (iso: string) => Date.parse(iso);

function setup(now = NOW) {
  const db: Database = openTasksDb(join(home.app, "tasks", "tasks.db"));
  const reg: BoardReg = {
    list: () => [{ id: LIVE, cwd: "/p", brainKey: "bk", projectKey: P, status: "working" } as ManagerRecord],
    workerList: () => [], approvalsOf: () => [], workNow: () => ({ working: false, last: "", shells: [] }),
  };
  const board = startBoard({ reg, db, log: () => {}, now: () => now });
  let n = 0;
  const say = (text: string, when: number, managerId = LIVE, project = P) =>
    capture(db, { managerId, project, cwd: "/p", uuid: `u${++n}`, text, channel: "web" }, when).id!;
  const ask = (title: string, when: number, managerId = LIVE, project = P, text = title) =>
    fileRows({ db, now: () => when }, { ids: [say(text, when, managerId, project)], action: "task", title, force: true, by: "manager:test" }).task!;
  const call = <T>(verb: "tasks.requests" | "tasks.request", args: unknown): Promise<T> => board.handlers[verb]!(args as never, {} as never) as Promise<T>;
  const page = (extra: Record<string, unknown> = {}) => call<RequestsPage>("tasks.requests", { project: P, tz: "UTC", ...extra });
  const detail = (id: number) => call<RequestDetail>("tasks.request", { id });
  return { db, board, say, ask, call, page, detail };
}

const keys = (p: RequestsPage) => p.days.flatMap((d) => d.rows.map((r) => r.key));

describe("tasks.requests", () => {
  afterEach(() => setPrivacy(false));

  test("a request that waits on a step of his names it; one in review has its own buttons", async () => {
    const s = setup();
    const parent = s.ask("video sound goes wrong", NOW);
    const { task: step } = upsertTask(s.db, { project: P, cwd: "/p", managerId: LIVE, scope: P, title: "Play a video loud", body: "", source: "manager", status: "todo", parentId: parent.id }, "manager:test", NOW);
    const row = async () => (await s.page()).days[0]!.rows[0]!;
    expect((await row()).step).toBeUndefined();
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [step.id]);
    expect((await row()).step).toEqual({ id: step.id, status: "todo" });
    s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [step.id]);
    expect((await row()).step).toBeUndefined();
  });

  test("days follow the browser's time zone, also across a clock change", async () => {
    const s = setup();
    s.ask("late on the first day", at("2026-11-30T15:59:00Z"));
    s.ask("just after local midnight", at("2026-11-30T16:01:00Z"));
    expect((await s.page({ tz: "Asia/Makassar" })).days.map((d) => d.day)).toEqual(["2026-12-01", "2026-11-30"]);
    // New York leaves summer time on 1 November 2026: 04:30Z is 00:30 that day, 05:30Z on the 2nd is still the 2nd.
    s.ask("before the clocks change", at("2026-11-01T04:30:00Z"));
    s.ask("after the clocks change", at("2026-11-02T05:30:00Z"));
    expect((await s.page({ tz: "America/New_York" })).days.map((d) => d.day).slice(1)).toEqual(["2026-11-02", "2026-11-01"]);
  });

  test("pages are whole days with no gap or repeat, and the first one names what is still open earlier", async () => {
    const s = setup();
    for (let day = 0; day < 8; day++) for (let i = 0; i < 9; i++) s.ask(`request ${day} number ${i}`, NOW - day * DAY - i * 60_000);
    s.db.run("UPDATE tasks SET status = 'done' WHERE title LIKE 'request 7 %' AND title NOT LIKE '%number 0'");
    const first = await s.page();
    expect(first.days.map((d) => d.rows.length)).toEqual([9, 9, 9, 9]);
    expect(keys(first).length).toBeGreaterThanOrEqual(PAGE_ROWS_MIN);
    expect(first.openEarlier).toHaveLength(28); // days 4-6 whole, one of day 7
    const second = await s.page({ before: first.next });
    expect(second.openEarlier).toBeUndefined();
    expect(second.next).toBeNull();
    const all = [...keys(first), ...keys(second)];
    expect(all).toHaveLength(72);
    expect(new Set(all).size).toBe(72);
  });

  test("page one still sends an old request he just added to, closed since", async () => {
    const s = setup();
    const old = s.ask("add the export button", NOW - 40 * DAY);
    for (let day = 0; day < 4; day++) for (let i = 0; i < 9; i++) s.ask(`request ${day} number ${i}`, NOW - day * DAY - i * 60_000);
    const later = s.say("and a csv export too", NOW + 1000);
    fileRows({ db: s.db, now: () => NOW + 1000 }, { ids: [later], action: "merge", into: old.id, by: "manager:test" });
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [old.id]);
    const first = await s.page();
    expect(keys(first)).not.toContain(`T:${old.id}`);
    expect(first.openEarlier!.find((r) => r.id === old.id)).toMatchObject({ state: "done", askedAt: NOW - 40 * DAY, saidAt: NOW + 1000 });
  });

  test("a removed chat is shown, another project is not, and unfiled words and questions are there", async () => {
    const s = setup();
    const gone = s.ask("add the export button", NOW - 1000, GONE);
    s.ask("a secret of another project", NOW, LIVE, "-other");
    const unfiled = s.say(`please fix the header\n\n${LINE}`, NOW);
    const question = s.say("how does the deploy work", NOW + 1);
    fileRows({ db: s.db, now: () => NOW }, { ids: [question], action: "question", answer: "It ships from main.", force: true, by: "manager:test" });
    const p = await s.page();
    expect(keys(p)).toEqual([`M:${unfiled}`, `T:${gone.id}`]);
    expect(p.days[0]!.rows[0]).toMatchObject({ id: null, state: "received", title: "please fix the header", status: null, chatOpen: true });
    expect(p.days[0]!.rows[1]).toMatchObject({ managerId: GONE, chatOpen: false, state: "next", status: "todo" });
    expect(p.days[0]!.talks).toEqual([{ id: question, managerId: LIVE, uuid: "u4", chatOpen: true, at: NOW + 1, text: "how does the deploy work", answer: "It ships from main." }]);
  });

  test("a cancelled request names who dropped it and why, without the evidence; reopened and done it names nobody", async () => {
    const s = setup();
    const cancel = (title: string, by: string, why: string | null) => {
      const t = s.ask(title, NOW - 1000);
      s.db.run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [t.id]);
      addHistory(s.db, t.id, { kind: "status", field: "status", old: "todo", new: "cancelled", why }, by, NOW);
      return t.id;
    };
    const said = cancel("drop with a reason", "manager:test", "covered elsewhere (evidence: see the page)");
    const silent = cancel("drop without a reason", "manager:test", null);
    const mine = cancel("dropped by the owner", "owner:web", null);
    const host = cancel("dropped by the host", "host", "too\nold ".repeat(60));
    const decided = s.ask("dropped by a decision", NOW - 1000);
    s.db.run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [decided.id]);
    addHistory(s.db, decided.id, { kind: "field", field: "decision", old: null, new: "drop", why: "changed my mind", ref: JSON.stringify({ from: "todo", to: "cancelled" }) }, "owner:web", NOW);
    const back = cancel("dropped then finished", "manager:test", "not needed");
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [back]);
    const rows = new Map((await s.page()).days.flatMap((d) => d.rows).map((r) => [r.id, r]));
    expect(rows.get(said)!.stopped).toEqual({ by: "manager", why: "covered elsewhere" });
    expect(rows.get(silent)!.stopped).toEqual({ by: "manager" });
    expect(rows.get(mine)!.stopped).toEqual({ by: "owner" });
    expect(rows.get(decided.id)!.stopped).toEqual({ by: "owner", why: "changed my mind" });
    expect(rows.get(host)!.stopped!.by).toBe("host");
    expect(rows.get(host)!.stopped!.why).toHaveLength(160);
    expect(rows.get(host)!.stopped!.why).not.toContain("\n");
    expect(rows.get(back)).not.toHaveProperty("stopped");
  });

  test("finished work is the manager's to check; the owner's only once the chat is gone", async () => {
    const s = setup();
    const here = s.ask("tidy the page", NOW - 2000);
    const gone = s.ask("tidy the footer", NOW - 1000, GONE);
    s.db.run("UPDATE tasks SET status = 'review' WHERE id IN (?, ?)", [here.id, gone.id]);
    const rows = async () => (await s.page()).days[0]!.rows;
    const [b, a] = await rows();
    expect(a).toMatchObject({ state: "checking", next: { who: "manager", what: null } });
    expect(a).not.toHaveProperty("yourCheck");
    expect(b).toMatchObject({ state: "checking", yourCheck: true, next: { who: "owner", what: null } });
  });

  test("a finished request that waits, runs or is closed is never his check, also with the chat gone", async () => {
    const s = setup();
    const parked = s.ask("try the sound", NOW - 5000, GONE);
    const asked = s.ask("pick a colour", NOW - 4000);
    const running = s.ask("build the page", NOW - 3000, GONE);
    const done = s.ask("ship the page", NOW - 2000, GONE);
    const dropped = s.ask("drop the page", NOW - 1000, GONE);
    s.db.run("UPDATE tasks SET status = 'review'");
    upsertTask(s.db, { project: P, cwd: "/p", managerId: GONE, scope: P, title: "Play it loud", body: "", source: "manager", status: "todo", assigneeName: "owner", parentId: parked.id }, "manager:test", NOW);
    addQuestion(s.db, { managerId: LIVE, project: P, taskId: asked.id, text: "Which colour?", recommend: null, options: [], askedAt: NOW, source: "tool" });
    upsertRun(s.db, { managerId: GONE, runKey: "r1", taskId: running.id, agentId: "r1", name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: NOW, evidence: null, commits: [] });
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [done.id]);
    s.db.run("UPDATE tasks SET status = 'cancelled' WHERE id = ?", [dropped.id]);
    const rows = (await s.page()).days[0]!.rows;
    expect(rows.map((r) => [r.id, r.state, r.next?.who, r.yourCheck])).toEqual([
      [dropped.id, "cancelled", undefined, undefined],
      [done.id, "done", undefined, undefined],
      [running.id, "working", undefined, undefined],
      [asked.id, "waiting", "owner", undefined],
      [parked.id, "waiting", "owner", undefined],
    ]);
  });

  test("cancelled is not done, finished has a closing time, and the last event never carries the reason", async () => {
    const s = setup();
    const dropped = s.ask("drop the old page", NOW - 3000);
    const checked = s.ask("check the new page", NOW - 2000);
    const stuck = s.ask("ship the settings page", NOW - 1000);
    s.db.run("UPDATE tasks SET status = 'cancelled', why = 'superseded by T-9' WHERE id = ?", [dropped.id]);
    s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [checked.id]);
    s.db.run("UPDATE tasks SET status = 'blocked', why = 'SEV2 rollback jargon' WHERE id = ?", [stuck.id]);
    addHistory(s.db, stuck.id, { kind: "status", old: "todo", new: "blocked", why: "SEV2 rollback jargon" }, "test", NOW);
    const [b, c, a] = (await s.page()).days[0]!.rows;
    expect(a).toMatchObject({ state: "cancelled", done: 0, total: 0, closedAt: expect.any(Number), result: "dropped" });
    expect(c).toMatchObject({ state: "checking", closedAt: null });
    expect(c).not.toHaveProperty("result");
    s.db.run("UPDATE tasks SET result = 'Halaman lama dibuang.' WHERE id = ?", [dropped.id]);
    expect((await s.page()).days[0]!.rows[2]!.result).toBe("Halaman lama dibuang.");
    expect(b).toMatchObject({ state: "stuck", last: { text: "Stuck: ship the settings page", say: { key: "stuck", what: "ship the settings page" } } });
    expect(JSON.stringify(b)).not.toContain("jargon");
    expect([b!.next, c!.next]).toEqual([{ who: "manager", what: null }, { who: "manager", what: null }]);
    expect(a).not.toHaveProperty("next");
  });

  test("page one totals the closed requests of all pages; later pages do not", async () => {
    const s = setup();
    for (let day = 0; day < 6; day++) for (let i = 0; i < 9; i++) s.ask(`request ${day} number ${i}`, NOW - day * DAY - i * 60_000);
    s.ask("a finished one elsewhere", NOW, LIVE, "-other");
    s.db.run("UPDATE tasks SET status = 'done' WHERE title LIKE '%number 1' OR title LIKE '%elsewhere'");
    s.db.run("UPDATE tasks SET status = 'cancelled' WHERE title LIKE 'request 5 number 2'");
    const first = await s.page();
    expect(first.closed).toEqual({ done: 6, cancelled: 1 });
    expect((await s.page({ before: first.next })).closed).toBeUndefined();
  });

  test("checked only when a run ended verified: closing by hand is not a check", async () => {
    const s = setup();
    const byHand = s.ask("close this one by hand", NOW - 3000);
    const verified = s.ask("verify this request", NOW - 2000);
    const doubted = s.ask("verify and then doubt it", NOW - 1000);
    for (const t of [verified, doubted]) {
      upsertRun(s.db, { taskId: t.id, managerId: LIVE, runKey: `r${t.id}`, role: "tester", startedAt: NOW - 500, agentId: null, name: null, model: null, wstatus: "done", link: "explicit", rid: null });
      s.db.run("UPDATE task_runs SET outcome = 'verified' WHERE task_id = ?", [t.id]);
    }
    s.db.run("UPDATE tasks SET status = 'done' WHERE id IN (?, ?, ?)", [byHand.id, verified.id, doubted.id]);
    s.db.run("UPDATE tasks SET unverified = 1 WHERE id = ?", [doubted.id]);
    const rows = (await s.page()).days[0]!.rows;
    expect(rows.map((r) => [r.title, r.state, r.checked])).toEqual([["verify and then doubt it", "done", false], ["verify this request", "done", true], ["close this one by hand", "done", false]]);
  });

  test("the detail has the journey and every message, and the pointing line is never sent", async () => {
    const s = setup();
    const t = s.ask("make the save button blue", NOW - 5000, LIVE, P, `make it blue\n\n${LINE}`);
    const more = s.say(`and bigger\n\n${LINE}`, NOW - 4000);
    fileRows({ db: s.db, now: () => NOW }, { ids: [more], action: "merge", into: t.id, by: "manager:test" });
    upsertRun(s.db, { taskId: t.id, managerId: LIVE, runKey: "r1", role: "coder", startedAt: NOW - 3000, agentId: null, name: null, model: null, wstatus: "running", link: "explicit", rid: null });
    const d = await s.detail(t.id);
    expect(d.messages.map((m) => m.text)).toEqual(["make it blue", "and bigger"]);
    expect(d.journey.asked).toBe("make it blue");
    expect(d.journey.events[0]!.say).toEqual({ key: "started", who: "Builder", what: "make the save button blue" });
    expect(JSON.stringify([d, await s.page()])).not.toContain("pointing at");
    // The row is the one the list shows, for a window opened where no list carries it.
    expect(d.row).toEqual((await s.page()).days[0]!.rows[0]!);
    await expect(s.detail(9999)).rejects.toThrow("no request T-9999");
  });

  test("a question older than the old 30-day window survives the prune", async () => {
    const s = setup();
    const q = s.say("what did we decide last month", NOW - 31 * DAY);
    fileRows({ db: s.db, now: () => NOW }, { ids: [q], action: "question", answer: "We keep the old queue.", force: true, by: "manager:test" });
    pruneInbox(s.db, NOW);
    expect((await s.page()).days[0]!.talks.map((x) => x.id)).toEqual([q]);
  });

  test("a bad time zone or before is a 400", async () => {
    const s = setup();
    for (const bad of [{ tz: "Mars/Base" }, { tz: "" }, { before: "yesterday" }]) await expect(s.page(bad)).rejects.toMatchObject({ reason: "invalid" });
  });

  test("all projects page without gap or repeat", async () => {
    const s = setup();
    for (let day = 0; day < 8; day++) for (let i = 0; i < 9; i++) s.ask(`request ${day} number ${i}`, NOW - day * DAY - i * 60_000, LIVE, `-p${i % 3}`);
    const read = (before?: string | null) => s.call<RequestsPage>("tasks.requests", { all: true, tz: "UTC", ...(before ? { before } : {}) });
    const first = await read();
    const second = await read(first.next);
    expect(second.next).toBeNull();
    const all = [...keys(first), ...keys(second)];
    expect(all).toHaveLength(72);
    expect(new Set(all).size).toBe(72);
    expect(first.openEarlier).toHaveLength(36);
    expect(first.days[0]!.rows[0]!.place).toEqual({ root: "/p", name: "p" });
    expect((await s.page({ project: "-p1" })).days[0]!.rows[0]).not.toHaveProperty("place");
  });

  test("hidden project never appears", async () => {
    const s = setup();
    s.ask("shown in the open", NOW);
    const secret = fileRows({ db: s.db, now: () => NOW }, {
      ids: [capture(s.db, { managerId: LIVE, project: "-hidden", cwd: "/hidden", uuid: "h1", text: "keep away", channel: "web" }, NOW).id!], action: "task", title: "keep this away", force: true, by: "manager:test",
    }).task!;
    capture(s.db, { managerId: LIVE, project: "-hidden", cwd: "/hidden", uuid: "h2", text: "not yet filed", channel: "web" }, NOW);
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [secret.id]);
    await applyConfig(hiddenBuild(["/hidden"]));
    const p = await s.call<RequestsPage>("tasks.requests", { all: true, tz: "UTC" });
    expect(keys(p)).toEqual(["T:1"]);
    expect(p.closed).toEqual({ done: 0, cancelled: 0 });
    expect(listTasks(s.db, { visible: true }).items.map((t) => t.title)).toEqual(["shown in the open"]);
    expect(listTasks(s.db, { visible: true }).counts.done).toBe(0);
    expect(listTasks(s.db, {}).items).toHaveLength(2);
  });

  test("two spellings are one project", async () => {
    const s = setup();
    s.ask("typed with capitals", NOW - 1000, LIVE, "-Work-App");
    s.ask("typed without any", NOW, LIVE, "-work-app");
    const one = await s.page({ project: "-work-app" });
    const all = await s.call<RequestsPage>("tasks.requests", { all: true, tz: "UTC" });
    const merged = process.platform === "darwin" || process.platform === "win32";
    expect(keys(one)).toEqual(merged ? ["T:2", "T:1"] : ["T:2"]);
    if (merged) expect(new Set(all.days[0]!.rows.map((r) => r.place)).size).toBe(1);
  });

  test("a search over every project also finds by the project's name; inside one project and when hidden it does not", async () => {
    const s = setup();
    const file = (project: string, cwd: string, title: string) => fileRows({ db: s.db, now: () => NOW }, {
      ids: [capture(s.db, { managerId: LIVE, project, cwd, uuid: title, text: title, channel: "web" }, NOW).id!], action: "task", title, force: true, by: "manager:test",
    }).task!.id;
    const report = file("-toko-melati", "/toko-melati", "Buat laporan harian");
    const unfiled = capture(s.db, { managerId: LIVE, project: "-toko-melati", cwd: "/toko-melati", uuid: "m1", text: "belum dicatat", channel: "web" }, NOW).id!;
    file("-other", "/other", "Buat laporan lain");
    file("-toko-rahasia", "/toko-rahasia", "Buat laporan rahasia");
    await applyConfig(hiddenBuild(["/toko-rahasia"]));
    const find = async (q: string) => keys(await s.call<RequestsPage>("tasks.requests", { all: true, tz: "UTC", q })).sort();
    expect(await find("melati")).toEqual([`M:${unfiled}`, `T:${report}`]);
    expect(await find("toko laporan")).toEqual([`T:${report}`]);
    expect(await find("toko laporan")).toEqual([`T:${report}`]);
    expect(await find("rahasia")).toEqual([]);
    expect(await find("zzz")).toEqual([]);
    expect(await find("")).toHaveLength(3);
    expect(keys(await s.page({ project: "-toko-melati", q: "melati" }))).toEqual([]);
  });

  test("no project and no all is a 400", async () => {
    const s = setup();
    s.ask("anything at all", NOW);
    for (const args of [{}, { all: false }, { all: "1" }, { project: "", all: true }]) await expect(s.call("tasks.requests", { tz: "UTC", ...args })).rejects.toMatchObject({ reason: "invalid" });
  });

  test("over HTTP: the project key, a required tz, and privacy mode masks paths", async () => {
    const s = setup();
    const secret = "/Volumes/work/acme-secret";
    s.ask(`read ${secret} for me`, NOW);
    const mod = makeTasksModule(async (r) => s.call(r.verb as "tasks.requests", r.args));
    const get = async (path: string) => (await mod.read(s.db, new URL(`http://x${path}`), new Request(`http://x${path}`, { headers: { "x-cm-token": "t" } }), { token: "t", readOnly: false } as never))!;
    expect((await get(`/api/tasks/requests?project=${P}`)).status).toBe(400);
    const url = `/api/tasks/requests?project=${P}&tz=UTC`;
    expect(await (await get(url)).text()).toContain("acme-secret");
    setPrivacy(true);
    const masked = await (await get(url)).text();
    expect(masked).toContain('"key":"T:1"');
    expect(masked).not.toContain(secret);
  });

  test("a row names its project key, as tasks.list does also in privacy mode; a hidden project's never leaves", async () => {
    const s = setup();
    s.ask("shown in the open", NOW);
    fileRows({ db: s.db, now: () => NOW }, { ids: [capture(s.db, { managerId: LIVE, project: "-hidden", cwd: "/hidden", uuid: "h1", text: "keep away", channel: "web" }, NOW).id!], action: "task", title: "keep this away", force: true, by: "manager:test" });
    await applyConfig(hiddenBuild(["/hidden"]));
    const mod = makeTasksModule(async (r) => s.call(r.verb as "tasks.requests", r.args));
    const get = async (path: string) => (await mod.read(s.db, new URL(`http://x${path}`), new Request(`http://x${path}`, { headers: { "x-cm-token": "t" } }), { token: "t", readOnly: false } as never))!;
    setPrivacy(true);
    for (const path of ["/api/tasks/requests?all=1&tz=UTC", `/api/tasks/requests?project=${P}&tz=UTC`]) {
      const body = await (await get(path)).text();
      expect(body).toContain(`"project":"${P}"`);
      expect(body).not.toContain("hidden");
    }
    expect(listTasks(s.db, { visible: true }).items.map((t) => t.project)).toEqual([P]);
  });

  test("a line cut by the length cap or sitting mid-text goes too", () => {
    expect(stripPointing(`one\n\n${LINE}\n\ntwo`)).toBe("one\n\ntwo");
    for (const cut of [8, 30, LINE.length - 3]) expect(stripPointing(`one\n\n${LINE.slice(0, cut)}`)).toBe("one");
    expect(stripPointing("list\n\n[1]")).toBe("list\n\n[1]");
  });

  test("a row carries his pictures from every message, oldest first, capped, without the deleted ones", async () => {
    const s = setup();
    const sha = (n: number) => n.toString(16).repeat(64);
    const attach = (uuid: string, ...shas: number[]) => recordRows(shas.map((n, idx) => {
      putBlob(sha(n), new Uint8Array([n]));
      return { uuid, idx, manager_id: LIVE, session_id: LIVE, kind: "user" as const, sha: sha(n), mime: "image/png", name: null, bytes: 1, by: "owner", at: NOW };
    }));
    const first = s.say("add the export button", NOW - 2000); // u1
    const filed = fileRows({ db: s.db, now: () => NOW }, { ids: [first], action: "task", title: "add the export button", force: true, by: "manager:test" }).task!;
    const more = s.say("and this", NOW - 1000); // u2
    s.db.run("UPDATE task_inbox SET task_id = ?, state = 'merged' WHERE id = ?", [filed.id, more]);
    attach("u2", 3, 4, 5, 6, 7, 8);
    attach("u1", 1, 2);
    const unfiled = s.say("not filed yet", NOW - 500); // u3
    attach("u3", 9);
    s.ask("nothing attached to this one", NOW - 100);
    deleteImages([{ uuid: "u1", idx: 1 }]);
    const rows = (await s.page()).days.flatMap((d) => d.rows);
    const of = (key: string) => rows.find((r) => r.key === key)!;
    const shown = of(`T:${filed.id}`).pictures!;
    expect(shown.total).toBe(7);
    expect(shown.items.map((p) => `${p.uuid}:${p.idx}`)).toEqual(["u1:0", "u2:0", "u2:1", "u2:2", "u2:3", "u2:4"]);
    expect(shown.items[0]).toMatchObject({ key: sha(1), mime: "image/png" });
    expect(of(`M:${unfiled}`).pictures).toMatchObject({ total: 1, items: [{ uuid: "u3", idx: 0 }] });
    expect(rows.filter((r) => r.pictures)).toHaveLength(2);
  });

  test("page one of 200 requests with 8 steps each stays under 150 ms", async () => {
    const s = setup();
    s.db.transaction(() => {
      for (let i = 0; i < 200; i++) {
        const t = s.ask(`big request number ${i}`, NOW - i * 3_600_000);
        for (let k = 0; k < 8; k++) upsertTask(s.db, { project: P, cwd: "/p", title: `step ${k} of ${i}`, source: "manager", managerId: LIVE, parentId: t.id, status: k < 4 ? "done" : "todo" }, "test", NOW);
      }
    })();
    const from = performance.now();
    const p = await s.page();
    const ms = performance.now() - from;
    console.info(`requests page one: ${ms.toFixed(0)} ms, ${keys(p).length} rows, ${p.openEarlier!.length} open earlier`);
    expect(ms).toBeLessThan(150);
  });
});

describe("what his view shows beside a request", () => {
  const wish = (db: Database, id: number, states: string[]) =>
    states.forEach((state, i) => db.run("INSERT INTO task_wishes (task_id, n, text, state) VALUES (?,?,?,?)", [id, i + 1, `wish ${i + 1}`, state]));
  const rowsById = async (s: ReturnType<typeof setup>) => new Map((await s.page()).days.flatMap((d) => d.rows).map((r) => [r.id, r]));

  test("wishes: done of those that still count, on an open request with two or more", async () => {
    const s = setup();
    const four = s.ask("four things to do", NOW - 6000);
    const more = s.ask("four things and two set aside", NOW - 5000);
    const one = s.ask("only one thing to do", NOW - 4000);
    const none = s.ask("nothing was listed here", NOW - 3000);
    const gone = s.ask("everything was set aside", NOW - 2000);
    const closed = s.ask("a finished list of things", NOW - 1000);
    wish(s.db, four.id, ["done", "done", "open", "open"]);
    wish(s.db, more.id, ["done", "done", "open", "open", "dropped", "moved"]);
    wish(s.db, one.id, ["open"]);
    wish(s.db, gone.id, ["dropped", "moved"]);
    wish(s.db, closed.id, ["done", "done"]);
    s.db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [closed.id]);
    const rows = await rowsById(s);
    expect(rows.get(four.id)!.wishes).toEqual({ done: 2, total: 4 });
    expect(rows.get(more.id)!.wishes).toEqual({ done: 2, total: 4 });
    for (const t of [one, none, gone, closed]) expect(rows.get(t.id)).not.toHaveProperty("wishes");
    expect((await s.detail(one.id)).wishes).toMatchObject([{ n: 1, text: "wish 1", state: "open" }]);
    expect((await s.detail(closed.id)).wishes).toHaveLength(2);
    expect(await s.detail(none.id)).not.toHaveProperty("wishes");
  });

  test("50 open requests with wishes: one query for all, and the counts say what the list of each request says", async () => {
    const s = setup();
    const LISTS = [["done", "open"], ["done", "dropped", "open"], ["moved", "dropped"], ["done", "done", "moved"], ["done"]];
    const status = (id: number, old: string, to: string, by: string, ref?: string) => addHistory(s.db, id, { kind: "status", field: "status", old, new: to, ...(ref ? { ref } : {}) }, by, NOW - 100);
    const decision = (id: number, act: string) => addHistory(s.db, id, { kind: "field", field: "decision", new: act, ref: "{}" }, "owner:loopback", NOW - 100);
    // What can have happened after the answers: some send the request back, so its answers count as open again, some do not.
    const EVENTS: ((id: number) => void)[] = [
      () => {}, (id) => decision(id, "reopen"), (id) => decision(id, "continue"), (id) => decision(id, "later"),
      (id) => status(id, "done", "todo", "manager:test"), (id) => status(id, "cancelled", "todo", "host"), (id) => status(id, "done", "todo", "manager:test", "decide:reopen"),
      (id) => { status(id, "done", "todo", "owner:loopback", "decide:reopen"); decision(id, "reopen"); }, (id) => status(id, "todo", "in_progress", "host"),
      (id) => {
        s.db.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at, resumed_at) VALUES (?, ?, ?, 'coder', 'running', 'explicit', 1, 2)", [LIVE, `r${id}`, id]);
        status(id, "done", "in_progress", "host", `r${id}`);
      },
    ];
    const add = (count: number) => {
      for (let i = 0; i < count; i++) {
        const { id } = s.ask(`request number ${i} of ${count}`, NOW - 10_000 + i);
        wish(s.db, id, LISTS[Math.floor(i / EVENTS.length) % LISTS.length]!);
        s.db.run("UPDATE task_wishes SET at = ? WHERE task_id = ?", [NOW - 200, id]);
        EVENTS[i % EVENTS.length]!(id);
      }
    };
    const query = s.db.query.bind(s.db);
    let asked = 0;
    s.db.query = ((sql: string) => (asked += Number(sql.includes("task_wishes")), query(sql))) as typeof s.db.query;
    const read = async () => {
      asked = 0;
      return { rows: await rowsById(s), asked };
    };
    add(2);
    expect((await read()).asked).toBe(1);
    add(50);
    const { rows, asked: queries } = await read();
    expect([rows.size, queries]).toEqual([52, 1]);
    const listed = (id: number) => {
      const list = wishesOf(s.db, id);
      const counted = list.filter((w) => w.state !== "dropped" && w.state !== "moved");
      return list.length > 1 && counted.length ? { done: counted.filter((w) => w.state === "done").length, total: counted.length } : undefined;
    };
    for (const [id, row] of rows) expect([id, row.wishes]).toEqual([id, listed(id!)]);
    expect(new Set([...rows.values()].map((r) => JSON.stringify(r.wishes))).size).toBeGreaterThan(5);
  });

  test("queue: in progress first, then priority, then the oldest, over the requests of one chat", async () => {
    const s = setup();
    const a = s.ask("asked first of all", NOW - 3000);
    const c = s.ask("asked in the middle", NOW - 2000);
    const b = s.ask("asked last of all", NOW - 1000);
    s.db.run("UPDATE tasks SET priority = 1 WHERE id = ?", [c.id]);
    s.db.run("UPDATE tasks SET status = 'in_progress' WHERE id = ?", [b.id]);
    const rows = await rowsById(s);
    expect([a, b, c].map((t) => rows.get(t.id)!.queue)).toEqual([{ pos: 3, of: 3 }, { pos: 1, of: 3 }, { pos: 2, of: 3 }]);
    expect((await s.detail(c.id)).row!.queue).toEqual({ pos: 2, of: 3 });
  });

  test("queue: a light one comes before a hard one in progress, one without an estimate between them", async () => {
    const s = setup();
    const hard = s.ask("rebuild the whole page", NOW - 3000);
    const unsaid = s.ask("nobody said how long", NOW - 2000);
    const light = s.ask("rename one button", NOW - 1000);
    s.db.run("UPDATE tasks SET status = 'in_progress', est_min = 240 WHERE id = ?", [hard.id]);
    s.db.run("UPDATE tasks SET est_min = 15 WHERE id = ?", [light.id]);
    const rows = await rowsById(s);
    expect([light, unsaid, hard].map((t) => rows.get(t.id)!.queue)).toEqual([{ pos: 1, of: 3 }, { pos: 2, of: 3 }, { pos: 3, of: 3 }]);
  });

  test("queue: what is not the manager's turn gets no place and is not counted", async () => {
    const s = setup();
    const first = s.ask("first one waiting", NOW - 9000);
    const second = s.ask("second one waiting", NOW - 8000);
    const owner = s.ask("waits on the owner", NOW - 7000);
    const held = s.ask("put off until later", NOW - 6000);
    const running = s.ask("a helper works on it", NOW - 5000);
    const review = s.ask("finished and in review", NOW - 4000);
    s.db.run("UPDATE tasks SET assignee_name = 'owner' WHERE id = ?", [owner.id]);
    s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?,?,'todo','owner',?)", [held.id, NOW + DAY, NOW]);
    s.db.run("UPDATE tasks SET status = 'backlog' WHERE id = ?", [held.id]);
    upsertRun(s.db, { managerId: LIVE, runKey: "r1", taskId: running.id, agentId: "r1", name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: NOW, evidence: null, commits: [] });
    s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [review.id]);
    const rows = await rowsById(s);
    expect([first, second].map((t) => rows.get(t.id)!.queue)).toEqual([{ pos: 1, of: 2 }, { pos: 2, of: 2 }]);
    for (const t of [owner, held, running, review]) expect(rows.get(t.id)).not.toHaveProperty("queue");
  });

  test("queue: none for a chat with one such request, nor for a request without a chat", async () => {
    const s = setup();
    s.ask("the only one here", NOW - 3000);
    s.ask("the only one there", NOW - 2000, GONE);
    const loose = [s.ask("lost its chat", NOW - 1000), s.ask("lost its chat too", NOW)];
    s.db.run("UPDATE tasks SET manager_id = NULL WHERE id IN (?, ?)", loose.map((t) => t.id));
    for (const row of (await rowsById(s)).values()) expect(row).not.toHaveProperty("queue");
  });

  test("a question carries its whole kept answer as one line; the question itself stays capped", async () => {
    const s = setup();
    const long = s.say("how does the deploy work", NOW);
    const bare = s.say("and the release", NOW + 1);
    fileRows({ db: s.db, now: () => NOW }, { ids: [long], action: "question", answer: "It ships.", force: true, by: "manager:test" });
    fileRows({ db: s.db, now: () => NOW }, { ids: [bare], action: "question", answer: "Later.", force: true, by: "manager:test" });
    s.db.run("UPDATE task_inbox SET answer = ? WHERE id = ?", [`${"abcdefg\n".repeat(30)}\n${LINE}`, long]);
    s.db.run("UPDATE task_inbox SET text = ? WHERE id = ?", ["question ".repeat(30), long]);
    s.db.run("UPDATE task_inbox SET answer = NULL WHERE id = ?", [bare]);
    const [none, kept] = (await s.page()).days[0]!.talks;
    expect(kept!.answer).toBe(Array(30).fill("abcdefg").join(" "));
    expect(kept!.text).toHaveLength(160);
    expect(kept!.text).toEndWith("…");
    expect(none).not.toHaveProperty("answer");
  });

  test("beside: open tasks and material outside his requests, on the first page without a search", async () => {
    const s = setup();
    for (let day = 0; day < 5; day++) for (let i = 0; i < 9; i++) s.ask(`request ${day} number ${i}`, NOW - day * DAY - i * 60_000, LIVE, "-asks");
    expect(await s.page({ project: "-asks" })).not.toHaveProperty("beside");
    const add = (title: string, more: { parentId?: number; status?: "done" } = {}) =>
      upsertTask(s.db, { project: "-asks", cwd: "/p", managerId: LIVE, title, body: "", source: "manager", status: "todo", ...more }, "test", NOW).task;
    const lone = add("a lone task");
    add("another lone task");
    add("a step of it", { parentId: lone.id });
    add("a finished task", { status: "done" });
    for (const title of ["a plan", "a study", "a note", "a closed plan"]) add(title);
    s.db.run("UPDATE tasks SET kind = 'plan' WHERE title IN ('a plan', 'a closed plan')");
    s.db.run("UPDATE tasks SET kind = 'research' WHERE title = 'a study'");
    s.db.run("UPDATE tasks SET source = 'brain' WHERE title = 'a note'");
    s.db.run("UPDATE tasks SET status = 'done' WHERE title = 'a closed plan'");
    const first = await s.page({ project: "-asks" });
    expect(first.beside).toEqual({ tasks: 2, material: 3 });
    expect((await s.call<RequestsPage>("tasks.requests", { all: true, tz: "UTC" })).beside).toEqual({ tasks: 2, material: 3 });
    expect(await s.page({ project: "-asks", before: first.next })).not.toHaveProperty("beside");
    expect(await s.page({ project: "-asks", q: "request" })).not.toHaveProperty("beside");
  });
});

describe("whose check a finished request is", () => {
  const HOUR = 3_600_000;
  /** A request in review that nothing moved for `age`, and its row. */
  const review = (age: number, managerId = LIVE) => {
    const s = setup();
    const id = s.ask("tidy the whole page", NOW - age, managerId).id;
    s.db.run("UPDATE tasks SET status = 'review' WHERE id = ?", [id]);
    const row = async () => (await s.page()).days[0]!.rows[0]!;
    return { ...s, id, row };
  };
  const seen = (r: RequestRow): unknown[] => [r.state, r.yourCheck, stateWord(r), mainAction(r, NOW)];
  const theirs: unknown[] = ["checking", undefined, "Being checked", null];
  const his: unknown[] = ["checking", true, "Needs checking", "accept"];

  test("case 1: chat there, moved 1 h ago: it is being checked", async () => {
    const r = await review(HOUR).row();
    expect(seen(r)).toEqual(theirs);
    expect(r).not.toHaveProperty("yourCheck");
  });

  test("case 2: chat there, moved 25 h ago: his, with the main button", async () => {
    const r = await review(25 * HOUR).row();
    expect(seen(r)).toEqual(his);
    expect(r.next).toEqual({ who: "owner", what: null });
    expect(r.movedAt).toBe(NOW - 25 * HOUR);
  });

  test("case 3: his at exactly 24 h, not one minute earlier", async () => {
    const s = review(YOUR_CHECK_MS);
    expect(seen(await s.row())).toEqual(his);
    s.db.run("UPDATE task_inbox SET at = at + 60000 WHERE task_id = ?", [s.id]);
    expect(seen(await s.row())).toEqual(theirs);
  });

  test("case 4: chat gone, moved 1 min ago: his at once", async () => {
    expect(seen(await review(60_000, GONE).row())).toEqual(his);
  });

  test.each([[HOUR, undefined], [25 * HOUR, true]] as const)("the board's step says the same whose check it is (moved %d ms ago)", async (age, expected) => {
    const s = review(age);
    const b = (await s.board.handlers.board!({ managerId: LIVE } as never, {} as never)) as Board;
    const step = b.steps.find((x) => x.id === `T-${s.id}`)!;
    expect(step.state).toBe("review");
    expect(step.yourCheck).toBe(expected);
  });

  test("the board's step says it waits for his answer only with an open question", async () => {
    const s = review(HOUR);
    const step = async () => ((await s.board.handlers.board!({ managerId: LIVE } as never, {} as never)) as Board).steps.find((x) => x.id === `T-${s.id}`)!;
    expect(await step()).not.toHaveProperty("waitsOnYou");
    addQuestion(s.db, { managerId: LIVE, project: P, taskId: s.id, text: "Which colour?", recommend: null, options: [], askedAt: NOW, source: "tool" });
    expect((await step()).waitsOnYou).toBe(true);
  });

  test("case 5: an open question or a step parked on him makes it waiting, never his check", async () => {
    const s = review(3 * DAY);
    addQuestion(s.db, { managerId: LIVE, project: P, taskId: s.id, text: "Which colour?", recommend: null, options: [], askedAt: NOW, source: "tool" });
    const asked = await s.row();
    expect(asked).toMatchObject({ state: "waiting" });
    expect(asked).not.toHaveProperty("yourCheck");
    s.db.run("DELETE FROM owner_questions");
    upsertTask(s.db, { project: P, cwd: "/p", managerId: LIVE, scope: P, title: "Play it loud", body: "", source: "manager", status: "todo", assigneeName: "owner", parentId: s.id }, "manager:test", NOW - 3 * DAY);
    const parked = await s.row();
    expect(parked).toMatchObject({ state: "waiting" });
    expect(parked).not.toHaveProperty("yourCheck");
  });

  test.each([["later", NOW + DAY], ["kept", null]] as const)("case 6: held (%s) and moved 3 days ago: not his check", async (state, until) => {
    const s = review(3 * DAY);
    // A held request is a `backlog` one with a hold (tasks.decide.ts).
    s.db.run("UPDATE tasks SET status = 'backlog' WHERE id = ?", [s.id]);
    s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?,?,'review','owner',?)", [s.id, until, NOW - 3 * DAY]);
    const r = await s.row();
    expect(r).toMatchObject({ state });
    expect(r).not.toHaveProperty("yourCheck");
  });

  test("case 7: a live run is never his check, whatever the age", async () => {
    const s = review(3 * DAY);
    upsertRun(s.db, { managerId: LIVE, runKey: "r1", taskId: s.id, agentId: "r1", name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: NOW - 3 * DAY, evidence: null, commits: [] });
    const r = await s.row();
    expect(r).toMatchObject({ state: "working" });
    expect(r).not.toHaveProperty("yourCheck");
  });

  test("case 8: after he writes on an old one it is being checked again", async () => {
    const s = review(25 * HOUR);
    expect(seen(await s.row())).toEqual(his);
    fileRows({ db: s.db, now: () => NOW }, { ids: [s.say("also check the footer", NOW)], action: "merge", into: s.id, by: "manager:test" });
    const r = await s.row();
    expect(r.movedAt).toBe(NOW);
    expect(seen(r)).toEqual(theirs);
  });
});

describe("what the request says of thinking again", () => {
  const note: Note = {
    why: "Every try only moved the scroll code around.", rootCause: "The page is drawn by a window behind.",
    sources: [{ date: "2026-11-12", url: "https://webkit.org/1", says: "a flag" }],
    ways: [1, 2, 3].map((n) => ({ n, name: `idea ${n}`, chance: n * 20, cost: "1 h", proof: "look", unusual: false })),
    firstTrial: { way: 1, worksWhen: "it scrolls", stopWhen: "1 hour" },
  };

  test("nothing without a note or a skip", async () => {
    const s = setup();
    const id = s.ask("fix the web page", NOW).id;
    expect(await s.detail(id)).not.toHaveProperty("rethink");
  });

  test("a skip alone is told", async () => {
    const s = setup();
    const id = s.ask("fix the web page", NOW).id;
    skipNote(s.db, id, "These are separate small wishes.", "manager:test", NOW);
    expect((await s.detail(id)).rethink).toEqual({ notes: [], skips: [{ at: NOW, why: "These are separate small wishes." }] });
  });

  test("a note with its ways, and every change of it moves the request", async () => {
    const s = setup();
    const id = s.ask("fix the web page", NOW - DAY).id;
    const moved = async () => (await s.detail(id)).row!.updatedAt;
    saveNote(s.db, id, note, "manager:test", NOW + 1);
    expect(await moved()).toBe(NOW + 1);
    endTrial(s.db, id, 1, "failed", "it stayed white", "manager:test", NOW + 2);
    expect(await moved()).toBe(NOW + 2);
    tryWay(s.db, id, 2, "manager:test", NOW + 3);
    expect(await moved()).toBe(NOW + 3);
    const ways = (await s.detail(id)).rethink!.notes[0]!.ways;
    expect(ways.map((w) => [w.n, w.state, w.learned])).toEqual([[1, "failed", "it stayed white"], [2, "trying", undefined], [3, "open", undefined]]);
  });
});
