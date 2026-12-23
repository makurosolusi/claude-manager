import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { goOnInNew, openWorkNote } from "../src/host/chat.next.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import { addQuestion, answerQuestion, openQuestions } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows, listInbox } from "../src/tasks/tasks.inbox.ts";
import { getTask, upsertTask } from "../src/tasks/tasks.store.ts";
import { GoesOnFrom, handOver, LeftToast, NearlyFull, nearlyFull } from "../src/web/components/workspace.next.chat.tsx";
import { useTempHome } from "./test.home.ts";

// P10 / W26: a chat that is nearly full goes on in a new one; nothing is lost and nothing is done twice.

// A stand-in claude: a turn starts on each user line and ends unless the line says "keep going".
const CHILD = `for await (const line of console) { const m = JSON.parse(line);
  if (m.request?.subtype === "set_permission_mode") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } } }));
  if (m.type === "user" && !line.includes("keep going")) console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid })); }`;
const home = useTempHome();
let reg: ManagerRegistry, db: Database, cwd: string, old: ManagerRecord, sent: { id: string; text: string }[], failSend = false;
const next = (id = old.id) => goOnInNew({ reg, db, takeover: (o, n) => `takeover of ${o.id} by ${n}`, changed: () => undefined, log: () => undefined }, id);
const now = (id: string) => reg.list().find((m) => m.id === id)!;

beforeEach(async () => {
  cwd = join(home.home, "proj");
  mkdirSync(cwd, { recursive: true });
  db = openTasksDb(join(home.home, "tasks.db"));
  sent = [];
  failSend = false;
  reg = new ManagerRegistry({
    claudeBin: ["bun", "-e", CHILD, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: { PATH: process.env.PATH ?? "" }, onEvent: () => undefined, settings: { ...MANAGERS_DEFAULTS, hostMaxManagers: 2 },
    loadSnapshot: () => null, save: () => undefined, log: () => undefined, state: { version: 1, managers: [], pins: {} }, findTranscript: () => null,
    firstTurn: (rec, text) => { if (failSend && rec.id !== old?.id) throw new Error("no room"); sent.push({ id: rec.id, text }); return text; },
    timeouts: { sigintAfterMs: 300, sigtermAfterMs: 300, sigkillAfterMs: 300 },
  });
  old = await reg.start({ cwd, separate: true, model: "sonnet", workspace: true });
  await reg.setPermissionMode(old.id, "plan", "test");
  reg.setTitle(old.id, { title: "Export page", rank: 3 }, "test");
});
afterEach(async () => { await reg.stopAll(); db.close(); });

const ask = (text: string) => capture(db, { managerId: old.id, project: "pk", cwd, uuid: crypto.randomUUID(), text, channel: "web" }, 1).id!;
const request = (title: string) => fileRows({ db, now: () => 1 }, { ids: [ask(title)], action: "task", title, by: "m", force: true }).task!;
const question = () => addQuestion(db, { managerId: old.id, project: "pk", taskId: null, text: "Blue or green?", recommend: null, options: [], askedAt: 1, source: "tool" });

describe("going on", () => {
  test("open requests with their steps, open questions and unread messages move; what is finished stays; one turn is sent", async () => {
    const [open, done] = [request("Build the export page"), request("Fix the login page")];
    const step = upsertTask(db, { project: "pk", cwd, managerId: old.id, scope: "pk", title: "a step", body: "", source: "manager", parentId: open.id, status: "todo" }, "m", 1).task;
    db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [done.id]);
    const q = question();
    const unread = ask("and make it fast please");
    const fresh = await next();
    expect([open.id, step.id, done.id].map((id) => getTask(db, id)!.managerId)).toEqual([fresh.id, fresh.id, old.id]);
    expect([openQuestions(db, fresh.id).map((x) => x.id), openQuestions(db, old.id)]).toEqual([[q.id], []]);
    expect(listInbox(db, { managerId: fresh.id }).map((r) => r.id)).toEqual([unread]);
    const turns = sent.filter((s) => s.id === fresh.id);
    expect(turns).toHaveLength(1);
    expect(turns[0]!.text).toContain(`takeover of ${old.id} by ${fresh.id}`);
    expect(turns[0]!.text).toContain(`T-${open.id}: Build the export page`);
    expect(turns[0]!.text).toContain(`Q-${q.id}: Blue or green?`);
    expect(turns[0]!.text).not.toContain("Fix the login page");
    expect(sent.filter((s) => s.id === old.id)).toEqual([]); // the old one is not woken
  });

  test("it is the same chat to him: model, own mode, title and names; each knows the other", async () => {
    await reg.rename(old.id, "Exports", "test");
    const { callName, pinned } = now(old.id);
    const fresh = now((await next()).id);
    expect(fresh).toMatchObject({ model: "sonnet", permissionMode: "plan", workspace: true, name: "Exports", callName, pinned, continuedFrom: { session: old.id, title: "Exports" } });
    expect(now(old.id).continuedIn).toBe(fresh.id);
    expect(now(old.id).callName).not.toBe(callName);
  });

  test("\"Don't ask\" is not taken along, for good or for one task", async () => {
    await reg.setPermissionMode(old.id, "bypassPermissions", "test", true);
    expect(now((await next()).id).permissionMode).toBeUndefined();
  });

  test("two clicks, at once or later, give one new chat", async () => {
    const [a, b] = await Promise.all([next(), next()]);
    const c = await next();
    expect(new Set([a!.id, b!.id, c.id]).size).toBe(1);
    expect(reg.list()).toHaveLength(2);
    expect(sent.filter((s) => s.id !== old.id)).toHaveLength(1);
  });

  test("what waited for the old chat's next turn is read once, in the new one", async () => {
    reg.recordExit(old.id, { exit: null, note: "The owner changed T-9." });
    const fresh = await next();
    expect(sent.find((s) => s.id === fresh.id)!.text).toContain("The owner changed T-9.");
    expect(now(old.id).note).toBeUndefined();
  });
});

describe("not now, or it fails: everything stays where it was", () => {
  test("while it works, or an answer of his is on its way", async () => {
    const t = request("Build the export page");
    const q = question();
    answerQuestion(db, q.id, "blue", "owner:loopback", 2);
    await expect(next()).rejects.toThrow("answer of yours");
    db.run("UPDATE owner_questions SET delivered_at = 3");
    await reg.send(old.id, "keep going", crypto.randomUUID());
    await expect(next()).rejects.toThrow("still working");
    expect([reg.list().length, getTask(db, t.id)!.managerId]).toEqual([1, old.id]);
  });

  test("the new chat can't take the turn: requests and questions go back, the new chat goes", async () => {
    const t = request("Build the export page");
    const q = question();
    failSend = true;
    await expect(next()).rejects.toThrow("everything is still here");
    expect([getTask(db, t.id)!.managerId, openQuestions(db, old.id).map((x) => x.id)]).toEqual([old.id, [q.id]]);
    expect([reg.list().map((m) => m.id), now(old.id).continuedIn]).toEqual([[old.id], undefined]);
    failSend = false;
    const fresh = await next(); // the next try works
    expect(getTask(db, t.id)!.managerId).toBe(fresh.id);
  });

  test("only the owner", async () => {
    expect((await routeIdAction(`/api/managers/${old.id}/recover`, { how: "next" }, "manager:x")).status).toBe(403);
  });
});

test("nothing open, nothing said about it", () => expect(openWorkNote({ requests: [], questions: [], unfiled: 0 })).toBe(""));

describe("the page", () => {
  const m = { id: "m1", title: "Export page" } as ManagerRecord;
  const line = (usedPct: number | null, over: object = {}) => renderToStaticMarkup(<NearlyFull manager={m} usedPct={usedPct} root="r" working={false} readOnly={false} {...over} />);
  test("one line under 20% left; quiet above, when not known, and where nothing can be written", () => {
    expect(line(81)).toContain("This chat is nearly full.");
    expect(line(81)).toContain("Go on in a new chat");
    expect([line(80), line(null), line(95, { readOnly: true })]).toEqual(["", "", ""]);
    expect([nearlyFull(80), nearlyFull(80.6), nearlyFull(undefined)]).toEqual([false, true, false]);
  });
  test("while it works the button waits, and says so", () => {
    expect(line(90, { working: true })).toMatch(/<button[^>]*disabled=""/);
    expect(line(90, { working: true })).toContain("when it is done");
  });
  test("the old chat is archived after the hand-over, never before; a failed archive is said, not lost", async () => {
    const steps: string[] = [];
    const deps = (fail = false) => ({ goOn: async () => (steps.push("go on"), { id: "m2" } as ManagerRecord), archive: async (p: readonly { sessionId: string }[]) => { steps.push(`archive ${p[0]!.sessionId}`); if (fail) throw new Error("busy"); } });
    expect(await handOver(m, deps())).toBe("m2");
    expect(steps).toEqual(["go on", "archive m1"]);
    expect(renderToStaticMarkup(<LeftToast chat="m2" />)).toContain("Undo");
    expect(renderToStaticMarkup(<LeftToast chat="other" />)).toBe("");
    expect(await handOver(m, deps(true))).toBe("m2");
    expect(renderToStaticMarkup(<LeftToast chat="m2" />)).toContain("still in the list: ");
    await expect(handOver(m, { ...deps(), goOn: async () => { throw new Error("no"); }, archive: async () => void steps.push("never") })).rejects.toThrow("no");
    expect(steps).not.toContain("never");
  });
  test("the new chat says where it came from", () => {
    expect(renderToStaticMarkup(<GoesOnFrom from={{ session: "s1", title: "Export page" }} />)).toContain('href="#/sessions/s1"');
    expect(renderToStaticMarkup(<GoesOnFrom from={undefined} />)).toBe("");
  });
});
