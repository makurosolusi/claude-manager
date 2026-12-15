import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostArgs, HostResult, HostVerb } from "../src/host/host.types.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import { reminderTools } from "../src/mcp/mcp.reminders.ts";
import { capsule } from "../src/policy/resume.capsule.ts";
import { sweepDue } from "../src/reminders/reminder.store.ts";
import { startTasks } from "../src/tasks/tasks.host.ts";
import { readOpenSnapshot } from "../src/tasks/tasks.open.ts";
import { chatRefOf, createFollow, originOrNull, turnOriginFor } from "../src/telegram/telegram.follow.ts";
import { STATUS_HEAD } from "../src/telegram/telegram.label.ts";
import { channelMemory } from "../src/telegram/telegram.memory.ts";
import { createPromises } from "../src/telegram/telegram.promises.ts";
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
  const promises = createPromises({ call, push: (i) => void pushed.push(i), followUp: (managerId, text, dedupe, keys) => void (notices.push({ text, dedupe }), follow.sent(managerId, keys)) /* as the notifier does once it went out */, follow, chatRef: () => chatRefOf(CHAT), now: () => clock.now });
  const remind = async (text: string, at?: string) =>
    JSON.parse((await reminderTools({ managerId: MID, project: dir }).find((t) => t.name === "remind_add")!.handler({ text, ...(at ? { at } : {}) })).content[0]!.text);
  const list = async () => (await tasks.handlers["tasks.list"]!({}, CTX) as HostResult<"tasks.list">).items;
  return { dir, transcript, follow, reg, tasks, pushed, notices, promises, remind, clock, list };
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
