import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostArgs, HostResult, HostVerb } from "../src/host/host.types.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { reminderTools } from "../src/mcp/mcp.reminders.ts";
import { capsule } from "../src/policy/resume.capsule.ts";
import { addReminder, doneReminder, markNextSession, snoozeReminder, sweepDue } from "../src/reminders/reminder.store.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { readOpenSnapshot } from "../src/tasks/tasks.open.ts";
import { chatRefOf, createFollow, originOrNull, turnOriginFor } from "../src/telegram/telegram.follow.ts";
import { STATUS_HEAD } from "../src/telegram/telegram.label.ts";
import { channelMemory } from "../src/telegram/telegram.memory.ts";
import { createPromises, reminderText } from "../src/telegram/telegram.promises.ts";
import { createReminded } from "../src/telegram/telegram.reminded.ts";
import { TELEGRAM_REMIND_DEFAULT_MS, type OutItem } from "../src/telegram/telegram.types.ts";
import { callLine, fakeReg, MID, resultLine, worker } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "tg-promises-"));
  dirs.push(d);
  return d;
};
const CHAT = 4242; // test-only chat id
const HOUR = 3_600_000;
const CTX = {} as HandlerContext;
const create = (id: string, subject: string) => `${callLine(id, "TaskCreate", { subject })}\n${resultLine(id, `Task #${id.slice(1)} created successfully: ${subject}`)}\n`;

/** A followed manager MID, the task ticker over a transcript, and the promise sender wired to the ticker's verbs. */
function setup() {
  const dir = tmp();
  const transcript = join(dir, "mgr.jsonl");
  writeFileSync(transcript, "");
  const follow = createFollow({ now: Date.now, redact: (t) => t, chatRef: () => chatRefOf(CHAT), log: () => undefined });
  const reg = fakeReg([{ id: MID, cwd: dir, projectKey: "-tmp-proj", brainKey: "-tmp-proj", transcriptPath: transcript }]);
  const tasks = startTasks({ reg, log: () => undefined, budgetPaused: () => false, dbPath: join(dir, "tasks.db"), everyMs: HOUR,
    originOf: (id, at) => originOrNull(id, () => turnOriginFor(id, at), () => undefined) });
  const pushed: OutItem[] = [];
  const notices: { text: string; dedupe: string }[] = [];
  const clock = { now: Date.now() };
  const call = async <V extends HostVerb>(verb: V, args: HostArgs<V>) => {
    if (verb === "workers.list") return { workers: reg.workerList((args as { managerId: string }).managerId) } as HostResult<V>;
    return (tasks.handlers[verb] as (a: unknown, c: HandlerContext) => Promise<HostResult<V>>)(args, CTX);
  };
  const remindedPath = join(dir, "reminded.json");
  const flags = { remindAll: true, paired: true };
  const make = () => createPromises({ call, push: (i) => void pushed.push(i), followUp: (managerId, text, dedupe, keys) => void (notices.push({ text, dedupe }), follow.sent(managerId, keys)) /* as the notifier does once it went out */, follow,
    reminded: createReminded(() => undefined, remindedPath), remindAll: () => flags.remindAll, chatRef: () => (flags.paired ? chatRefOf(CHAT) : null), now: () => clock.now });
  const promises = make();
  const remind = async (text: string, at?: string) =>
    JSON.parse((await reminderTools({ managerId: MID, project: dir }).find((t) => t.name === "remind_add")!.handler({ text, ...(at ? { at } : {}) })).content[0]!.text);
  const list = async () => (await tasks.handlers["tasks.list"]!({}, CTX) as HostResult<"tasks.list">).items;
  return { dir, transcript, follow, reg, tasks, pushed, notices, promises, remind, clock, list, make, flags };
}

describe("promises made on Telegram", () => {
  test("only tasks made in the turn the owner's Telegram message started carry the chat; completions go out batched, once", async () => {
    const s = setup();
    s.follow.start(MID, "analyse the repo and tell me");
    s.follow.turn(MID, true);
    writeFileSync(s.transcript, `${create("c1", "Send the browser-use conclusion")}${create("c2", "Write the summary")}`);
    await Bun.sleep(5);
    s.follow.turn(MID, false);
    await Bun.sleep(5);
    writeFileSync(s.transcript, create("c3", "Unrelated cleanup"), { flag: "a" }); // a later self-started turn, still in the window
    await s.tasks.tick();
    const byTitle = new Map((await s.list()).map((t) => [t.title, t]));
    expect(byTitle.get("Send the browser-use conclusion")!.origin).toEqual({ channel: "telegram", chatRef: chatRefOf(CHAT) });
    expect(byTitle.get("Unrelated cleanup")!.origin).toBeNull();
    expect(readOpenSnapshot()!.managers[MID]!.filter((t) => t.tg).length).toBe(2);

    writeFileSync(s.transcript, ["1", "2", "3"].map((n) => callLine(`u${n}`, "TaskUpdate", { taskId: n, status: "completed" })).join("\n") + "\n", { flag: "a" });
    await s.tasks.tick();
    await s.promises.tick();
    await s.promises.tick();
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0]!.text).toContain("Done, as the manager promised: ");
    for (const title of ["Send the browser-use conclusion", "Write the summary"]) expect(s.notices[0]!.text).toContain(`T-${byTitle.get(title)!.id} "${title}"`);
    expect(s.notices[0]!.text).not.toContain("Unrelated cleanup");
    expect(s.pushed).toEqual([]);
    s.tasks.dispose();
  });

  test("remind_add without a time in a followed turn fires after the default and reaches the chat; outside the window it stays next-session", async () => {
    const s = setup();
    const before = await s.remind("not followed yet");
    expect(before).toMatchObject({ due: "next-session" });
    expect(before.origin).toBeUndefined();
    s.follow.start(MID, "remind me");
    const r = await s.remind("send the conclusion");
    expect(r.origin).toEqual({ channel: "telegram", chatRef: chatRefOf(CHAT) });
    expect(Math.abs(Date.parse(r.due) - (Date.now() + TELEGRAM_REMIND_DEFAULT_MS))).toBeLessThan(60_000);
    await s.promises.tick();
    expect(s.pushed).toEqual([]);
    s.clock.now = Date.now() + 2 * HOUR;
    await sweepDue(new Date(s.clock.now));
    await s.promises.tick();
    await s.promises.tick();
    expect(s.pushed.map((p) => [p.text, p.urgent])).toEqual([[`Reminder the manager set for you (${r.id}): "send the conclusion"`, true]]);
    s.tasks.dispose();
  });

  test("a reminder set anywhere (owner or manager, no Telegram origin) goes to the chat once when due, also after a restart; a snooze sends it again at its new time", async () => {
    const s = setup();
    const mine = (t: string) => s.pushed.filter((p) => p.text.includes(t));
    const at = new Date(s.clock.now + HOUR).toISOString();
    const owner = await addReminder({ text: "call the bank", due: at, scope: "global" }, "owner");
    const mgr = await addReminder({ text: "check the deploy", due: at, scope: "global" }, `manager:${MID}`);
    await s.promises.tick();
    expect(mine("call the bank")).toEqual([]);
    s.clock.now += HOUR;
    await s.promises.tick();
    await s.promises.tick();
    expect(mine("call the bank").map((p) => [p.text, p.urgent, p.kind])).toEqual([[reminderText(owner), true, "other"]]);
    expect(reminderText(owner)).toMatch(/^Reminder: "call the bank"\nDue \d{4}-\d\d-\d\d \d\d:\d\d\. Open Reminders in the dashboard/);
    expect(mine("check the deploy")).toHaveLength(1);
    await s.make().tick(); // a host restart: the sent record is on disk
    expect(mine("call the bank")).toHaveLength(1);
    const later = await snoozeReminder(owner.id, new Date(s.clock.now + HOUR).toISOString(), "owner");
    await s.promises.tick();
    expect(mine("call the bank")).toHaveLength(1);
    s.clock.now += HOUR;
    await s.promises.tick();
    expect(mine("call the bank").map((p) => p.text)).toEqual([reminderText(owner), reminderText(later)]);
    await doneReminder(mgr.id, `manager:${MID}`);
    s.tasks.dispose();
  });

  test("not sent: telegram false, next-session, more than 24 h late, done, the setting off, or no paired chat", async () => {
    const s = setup();
    const mine = () => s.pushed.filter((p) => p.text.includes("quiet one"));
    const past = new Date(s.clock.now - 60_000).toISOString();
    await addReminder({ text: "quiet one: opted out", due: past, scope: "global", telegram: false }, "owner");
    await addReminder({ text: "quiet one: two days late", due: new Date(s.clock.now - 48 * HOUR).toISOString(), scope: "global" }, "owner");
    const done = await addReminder({ text: "quiet one: done", due: past, scope: "global" }, "owner");
    await doneReminder(done.id, "owner");
    await addReminder({ text: "quiet one: next session", due: "next-session", scope: "global" }, "owner");
    await markNextSession(s.dir, new Date(s.clock.now - 1000));
    await sweepDue(new Date(s.clock.now));
    await s.promises.tick();
    expect(mine()).toEqual([]);

    const later = await addReminder({ text: "quiet one: setting off", due: past, scope: "global" }, "owner");
    s.flags.remindAll = false;
    await s.promises.tick();
    s.flags.paired = false;
    s.flags.remindAll = true;
    await s.promises.tick();
    expect(mine()).toEqual([]);
    s.flags.paired = true;
    await s.promises.tick();
    expect(mine().map((p) => p.text)).toEqual([reminderText(later)]);
    await doneReminder(later.id, "owner");
    s.tasks.dispose();
  });

  test("a status question mid-job: the status line lists the running worker and the open promise, agent text quoted", async () => {
    const s = setup();
    expect(await s.promises.statusNote(MID)).toBeNull();
    s.follow.start(MID, "analyse");
    s.reg.workers.set(MID, [worker({ taskId: "w1", name: "wkr-research-01", type: "researcher", description: "analyse browser-use", startedAt: new Date(s.clock.now - 5 * 60_000).toISOString() })]);
    const r = await s.remind("send the conclusion", "in 1h");
    const line = await s.promises.statusNote(MID);
    expect(line).toBe(`${STATUS_HEAD} worker wkr-research-01 (researcher, running 5 min) "analyse browser-use"; reminder ${r.id} "send the conclusion".`);
    s.tasks.dispose();
  });

  test("the resume capsule carries the last channel, the last exchanges and the open promises", async () => {
    const s = setup();
    s.follow.start(MID, "analyse browser-use for this repo");
    s.follow.sent(MID, ["Analysis running; I send the conclusion when it is done."], "Analysis running; I send the conclusion when it is done.");
    await s.remind("send the conclusion", "in 1h");
    const mem = channelMemory(MID, Date.now());
    expect(mem).toMatchObject({ followed: true });
    const out = capsule(null, new Map(), Date.now(), null, mem);
    expect(out).toContain("## Owner channel\n- Last channel: Telegram, the paired owner on his phone (last exchange 0 min ago); your final message of each turn still goes back to that chat.");
    expect(out).toContain("- Owner: analyse browser-use for this repo\n- You: Analysis running; I send the conclusion when it is done.");
    expect(out).toMatch(/## Open promises to the owner on Telegram \(send each result there\)\n- reminder r\d+ \(due [^)]+\): send the conclusion/);
    expect(channelMemory("someone-else", Date.now())).toBeNull();
    s.tasks.dispose();
  });

  test("the origin column is added on open without a schema-version bump, so an older binary still opens the db", () => {
    const s = setup();
    const db = s.tasks.db!;
    expect(db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().map((c) => c.name)).toContain("origin");
    expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(2);
    s.tasks.dispose();
  });
});
