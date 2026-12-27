import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { goOnInNew, openWorkNote, settleHandOvers } from "../src/host/chat.next.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { routeIdAction } from "../src/server/managers.id.api.ts";
import { addQuestion, answerQuestion, claimDelivery, getQuestion, openQuestions } from "../src/tasks/questions.store.ts";
import { openWorkOf } from "../src/tasks/tasks.handover.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { capture, fileRows, listInbox } from "../src/tasks/tasks.inbox.ts";
import { getTask, upsertTask } from "../src/tasks/tasks.store.ts";
import { ChatMenuItems } from "../src/web/components/workspace.chat.menu.tsx";
import * as nextChat from "../src/web/components/workspace.next.chat.tsx";
import { useTempHome } from "./test.home.ts";

// P10 / W26: a chat goes on in a new one from its menu; nothing is lost and nothing is done twice.

// A stand-in claude: a turn starts on each user line and ends unless the line says "keep going".
const CHILD = `for await (const line of console) { const m = JSON.parse(line);
  if (m.request?.subtype === "set_permission_mode") console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } } }));
  if (m.type === "user" && !line.includes("keep going")) console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid })); }`;
const home = useTempHome();
let reg: ManagerRegistry, db: Database, cwd: string, old: ManagerRecord, sent: { id: string; text: string }[], failSend = false;
let saved: HostState;
/** `told`: runs right before the new chat gets its first turn. */
const deps = (told: () => void = () => undefined) => ({ reg, db, takeover: (o: ManagerRecord, n: string) => (told(), `takeover of ${o.id} by ${n}`), changed: () => undefined, log: () => undefined });
const next = (id = old.id, told?: () => void) => goOnInNew(deps(told), id);
const now = (id: string) => reg.list().find((m) => m.id === id)!;
const registry = (state: HostState) => new ManagerRegistry({
  claudeBin: ["bun", "-e", CHILD, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: { PATH: process.env.PATH ?? "" }, onEvent: () => undefined, settings: { ...MANAGERS_DEFAULTS, hostMaxManagers: 2 },
  loadSnapshot: () => null, save: (s) => { saved = structuredClone(s); }, log: () => undefined, state, findTranscript: () => null,
  firstTurn: (rec, text) => { if (failSend && rec.id !== old?.id) throw new Error("no room"); sent.push({ id: rec.id, text }); return text; },
  timeouts: { sigintAfterMs: 300, sigtermAfterMs: 300, sigkillAfterMs: 300 },
});

beforeEach(async () => {
  cwd = join(home.home, "proj");
  mkdirSync(cwd, { recursive: true });
  db = openTasksDb(join(home.home, "tasks.db"));
  sent = [];
  failSend = false;
  reg = registry({ version: 1, managers: [], pins: {} });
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
    expect(now(old.id)).toMatchObject({ callName: `${callName}-old`, animal: fresh.animal, callNameSource: "auto" });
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

describe("only one of the two goes on", () => {
  const word = (id: string, text: string) => reg.send(id, text, crypto.randomUUID(), "owner");

  test("the old chat is put to sleep and the new one works; a message of his still wakes the old one", async () => {
    expect(now(old.id).pid).not.toBeNull();
    const fresh = await next();
    expect([now(old.id).pid, now(old.id).status, now(fresh.id).pid === null]).toEqual([null, "suspended", false]);
    await word(old.id, "are you still there?");
    expect(now(old.id).pid).not.toBeNull();
    expect(sent.at(-1)).toEqual({ id: old.id, text: "are you still there?" });
  });

  test("a message of his that came in during the hand-over is worked on, not cut", async () => {
    let said: Promise<unknown> | undefined;
    await next(old.id, () => { said = word(old.id, "keep going"); });
    await said;
    expect([now(old.id).pid === null, reg.workNow(old.id).working]).toEqual([false, true]);
  });

  test("a sleep that fails is logged, and the hand-over stands", async () => {
    const logs: string[] = [];
    reg.stopWhenQuiet = async () => { throw new Error("no signal"); };
    const fresh = await goOnInNew({ ...deps(), log: (l) => logs.push(l) }, old.id);
    expect(now(old.id).continuedIn).toBe(fresh.id);
    expect(logs.some((l) => l.includes(old.id) && l.includes("no signal"))).toBe(true);
  });
});

describe("what comes in while it happens", () => {
  /** Runs `then` in the gap between the last look at the old chat and the move. */
  const inGap = (then: () => void) => { const own = reg.setPermissionMode.bind(reg); reg.setPermissionMode = async (...a) => { const r = await own(...a); then(); return r; }; };

  test("\"Don't ask\" lent to the old chat ends with it, at once", async () => {
    await reg.lendMode(old.id, "test", true, () => ({ row: 0, running: false, task: null }));
    expect(now(old.id).modeTask?.on).toBe(true);
    const fresh = await next();
    expect([now(old.id).modeTask, now(old.id).modeBack?.to, now(fresh.id).modeTask]).toEqual([undefined, "plan", undefined]);
  });

  test("an answer given in the gap goes to the new chat", async () => {
    const q = question();
    inGap(() => void answerQuestion(db, q.id, "blue", "owner:loopback", 2));
    const fresh = await next();
    expect(getQuestion(db, q.id)).toMatchObject({ managerId: fresh.id, state: "answered", answer: "blue", delivered: false });
    expect(sent.find((s) => s.id === fresh.id)!.text).not.toContain("Blue or green?"); // it has its answer
  });

  test("an answer already being delivered to the old chat stops the hand-over; it stays there", async () => {
    const [t, q] = [request("Build the export page"), question()];
    inGap(() => { answerQuestion(db, q.id, "blue", "owner:loopback", 2); claimDelivery(db, [q.id], "u1"); });
    await expect(next()).rejects.toThrow("answer of yours");
    expect([getQuestion(db, q.id)!.managerId, getTask(db, t.id)!.managerId, now(old.id).continuedIn, reg.list().length]).toEqual([old.id, old.id, undefined, 1]);
  });

  test("a note that comes while the new chat is told goes to the new chat, once", async () => {
    reg.recordExit(old.id, { exit: null, note: "T-9 changed." });
    const fresh = await next(old.id, () => reg.recordExit(old.id, { exit: null, note: "Q-3: his answer is green." }));
    expect(sent.find((s) => s.id === fresh.id)!.text).toContain("T-9 changed.");
    expect([now(fresh.id).note, now(old.id).note]).toEqual(["Q-3: his answer is green.", undefined]);
  });
});

describe("the host dies in the middle", () => {
  /** What is on disk at the moment the new chat is about to be told, as the next host finds it. */
  async function crashed(began = false, live = false) {
    const [t, q] = [request("Build the export page"), question()];
    await reg.lendMode(old.id, "test", true, () => ({ row: 0, running: false, task: null }));
    let state: HostState | undefined;
    const path = join(home.home, "tasks.after.db");
    const fresh = await next(old.id, () => { state = structuredClone(saved); writeFileSync(path, db.serialize()); });
    await reg.stopAll();
    db.close();
    db = openTasksDb(path);
    if (began) state!.managers.find((m) => m.id === fresh.id)!.transcriptPath = "/t.jsonl";
    reg = registry(state!);
    expect(getTask(db, t.id)!.managerId).toBe(fresh.id); // the move was done
    if (live) await reg.resume(old.id); // as a child handed over by the last host is
    await settleHandOvers(deps());
    return { t, q, fresh };
  }

  test("before the new chat was told: everything goes back at the next start, and it can be tried again", async () => {
    const { t, q, fresh } = await crashed();
    expect([getTask(db, t.id)!.managerId, openQuestions(db, old.id).map((x) => x.id)]).toEqual([old.id, [q.id]]);
    expect([reg.list().map((m) => m.id), now(old.id).continuedIn]).toEqual([[old.id], undefined]);
    const again = await next();
    expect(again.id).not.toBe(fresh.id);
    expect(sent.find((s) => s.id === again.id)!.text).toContain("Build the export page");
  });

  test("after it was told: the hand-over stands and is finished", async () => {
    const { t, fresh } = await crashed(true);
    expect([getTask(db, t.id)!.managerId, now(old.id).continuedIn, now(old.id).modeTask]).toEqual([fresh.id, fresh.id, undefined]);
    expect(now(fresh.id).takesOver).toBeUndefined();
    expect((await next()).id).toBe(fresh.id);
  });

  test("an old chat still running when its hand-over is finished at start is put to sleep", async () => {
    await crashed(true, true);
    expect(now(old.id).pid).toBeNull();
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

test("nothing open, nothing said about it", () => expect(openWorkNote({ requests: [], tasks: [], questions: [], unfiled: 0 })).toBe(""));

test("the new chat hears of its other open work too: capped, one line each, masked, without documents", () => {
  const dbx = openTasksDb(join(home.app, "tasks", "next.db"));
  try {
    const add = (title: string, i: number, kind: string | null = null) => {
      const { id } = upsertTask(dbx, { project: "p", cwd: "/p", managerId: "m-old", title, source: "manager", status: "todo", extId: `n${i}` }, "t", i + 1).task;
      if (kind) dbx.run("UPDATE tasks SET kind = ? WHERE id = ?", [kind, id]);
      return id;
    };
    const requests = [add("Build the export", 0, "request"), add("Fix the login", 1, "request")];
    const long = add(`A long\ntitle password=hunter2hunter2 ${"l".repeat(500)}`, 2);
    for (let i = 3; i < 27; i++) add(`own step ${i}`, i);
    const document = add("A plan for it", 27, "plan");
    const note = openWorkNote(openWorkOf(dbx, "m-old"));
    const [asked, other] = note.split("\n\n");
    expect(asked!.split("\n")).toEqual(["Open requests of the owner, now yours:", `- T-${requests[0]}: Build the export`, `- T-${requests[1]}: Fix the login`]);
    expect(other!.split("\n")).toHaveLength(22);
    expect(other!.split("\n")[0]).toBe("Other open work, now yours:");
    expect(other!.split("\n")[1]).toStartWith(`- T-${long}: A long title `);
    expect(other!.split("\n").at(-1)).toBe("- and 5 more");
    expect(note).not.toContain("hunter2hunter2");
    expect(note).not.toContain(`T-${document}:`);
  } finally {
    dbx.close();
  }
});

const { GoesOnFrom, GoesOnLine, handOver, LeftToast } = nextChat;

describe("the page", () => {
  const m = { id: "m1", title: "Export page" } as ManagerRecord;
  test("a full chat says nothing: no strip, no advice", () => {
    expect(Object.keys(nextChat).sort()).toEqual(["GoesOnFrom", "GoesOnIn", "GoesOnLine", "LeftToast", "handOver"]);
  });
  test("its menu offers a new chat beside Rename and Archive, only where the page gives it", () => {
    const menu = renderToStaticMarkup(<ChatMenuItems chat={{ onRename: () => {}, onNext: () => {}, onArchive: () => {} }} />);
    expect([...menu.matchAll(/data-more="(\w+)"/g)].map((x) => x[1])).toEqual(["rename", "next", "archive"]);
    expect(menu).toContain("Go on in a new chat");
    expect(menu).not.toContain("disabled");
    expect(renderToStaticMarkup(<ChatMenuItems chat={{ onArchive: () => {} }} />)).not.toContain("Go on in a new chat");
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
  test("the old chat says where it goes on, only while that chat is listed", () => {
    const listed = [{ id: "m2", sessionId: "s2", title: "Export page" }] as ManagerRecord[];
    const line = renderToStaticMarkup(<GoesOnLine to="m2" managers={listed} />);
    expect(line).toContain("Goes on in");
    expect(line).toContain('href="#/sessions/s2"');
    expect(line).toContain("Export page</a>");
    expect(renderToStaticMarkup(<GoesOnLine to="gone" managers={listed} />)).toBe("");
    expect(renderToStaticMarkup(<GoesOnLine to={undefined} managers={listed} />)).toBe("");
  });
  test("the new chat says where it came from", () => {
    expect(renderToStaticMarkup(<GoesOnFrom from={{ session: "s1", title: "Export page" }} />)).toContain('href="#/sessions/s1"');
    expect(renderToStaticMarkup(<GoesOnFrom from={undefined} />)).toBe("");
  });
});
