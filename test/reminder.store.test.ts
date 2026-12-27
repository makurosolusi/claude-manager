import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { remindersBlock } from "../src/commands/hook.reminders.ts";
import { appendEvent, eventsPath } from "../src/events/events.log.ts";
import {
  addReminder, canChange, doneReminder, editReminder, listReminders, markNextSession, removeReminder, reminderHistory, snoozeReminder, sweepDue,
} from "../src/reminders/reminder.store.ts";
import { projectRootOf } from "../src/host/pins.ts";
import { NEXT_SESSION } from "../src/reminders/reminder.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = new Date("2026-12-02T10:00:00.000Z");
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const add = (text: string, over: Record<string, unknown> = {}, by = "owner") =>
  addReminder({ text, due: at(60).toISOString(), scope: "project", project: "/work/a", ...over }, by, T0);
const events = () => { try { return readFileSync(eventsPath(), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

describe("permissions", () => {
  test("owner changes anything; a manager only its own, but reads all", async () => {
    const mine = await add("mine", {}, "manager:m1");
    const theirs = await add("theirs", {}, "owner");
    expect(canChange("owner", mine)).toBe(true);
    expect(canChange("manager:m1", mine)).toBe(true);
    expect(canChange("manager:m2", mine)).toBe(false);
    expect(canChange("manager:m1", theirs)).toBe(false);
    await expect(editReminder(theirs.id, { text: "x" }, "manager:m1", T0)).rejects.toThrow(/cannot change reminder r2/);
    await expect(removeReminder(theirs.id, "manager:m1", T0)).rejects.toThrow(/written by owner/);
    expect((await listReminders({ limit: 10 })).items).toHaveLength(2);
  });

  test("validates actor, text, scope and due", async () => {
    await expect(add("x", {}, "bob")).rejects.toThrow(/invalid actor/);
    await expect(add("")).rejects.toThrow(/required/);
    await expect(add("y".repeat(301))).rejects.toThrow(/limit is 300/);
    await expect(add("x", { scope: "project", project: "" })).rejects.toThrow(/needs a project/);
    await expect(add("x", { due: "tomorrow" })).rejects.toThrow(/invalid due/);
  });

  test("masks secrets in text", async () => {
    const r = await add(`use sk-ant-api03-${"A1b2C3d4".repeat(6)} now`);
    expect(r.text).not.toContain("A1b2C3d4");
  });
});

describe("operations and history", () => {
  test("every op is recorded with before/after, newest first, filterable and paged", async () => {
    const r = await add("call bank");
    await editReminder(r.id, { text: "call the bank" }, "owner", at(1));
    await snoozeReminder(r.id, at(120).toISOString(), "owner", at(2));
    await doneReminder(r.id, "owner", at(3));
    await removeReminder(r.id, "owner", at(4));
    const other = await add("other");
    const h = reminderHistory({ id: r.id, limit: 10 });
    expect(h.items.map((x) => x.op)).toEqual(["rm", "done", "snooze", "edit", "add"]);
    expect(h.items[3]!.before!.text).toBe("call bank");
    expect(h.items[3]!.after!.text).toBe("call the bank");
    expect(h.items[0]!.after!.status).toBe("deleted");
    expect(reminderHistory({ limit: 100 }).items).toHaveLength(6);
    const p1 = reminderHistory({ limit: 2 });
    expect(p1.items.map((x) => x.id)).toEqual([other.id, r.id]);
    const p2 = reminderHistory({ limit: 100, before: p1.next });
    expect(p2.items).toHaveLength(4);
    expect(p2.next).toBeUndefined();
  });

  test("delete is soft: hidden from the default list, still listed by status, cannot be edited", async () => {
    const r = await add("gone");
    await removeReminder(r.id, "owner", T0);
    expect((await listReminders()).items).toEqual([]);
    expect((await listReminders({ status: "deleted" })).items[0]!.id).toBe(r.id);
    await expect(editReminder(r.id, { text: "x" }, "owner", T0)).rejects.toThrow(/not found/);
  });

  test("list filters by project (global included) and pages by id", async () => {
    await add("a1");
    await add("b1", { project: "/work/b" });
    await add("g1", { scope: "global", project: undefined });
    await add("a2");
    expect((await listReminders({ project: "/work/a" })).items.map((r) => r.text)).toEqual(["a2", "g1", "a1"]);
    const p1 = await listReminders({ limit: 3 });
    expect(p1.items).toHaveLength(3);
    const p2 = await listReminders({ limit: 3, before: p1.next });
    expect(p2.items.map((r) => r.text)).toEqual(["a1"]);
    expect(p2.next).toBeUndefined();
  });

  test("a new due re-arms a reminder that already fired", async () => {
    const r = await add("rearm");
    await sweepDue(at(61));
    const e = await editReminder(r.id, { due: at(200).toISOString() }, "owner", at(62));
    expect(e.notifiedAt).toBeUndefined();
    expect((await sweepDue(at(201))).map((x) => x.id)).toEqual([r.id]);
  });

  test("the same due reopens a done reminder without re-arming it, so an undo never fires it twice", async () => {
    const r = await add("undo");
    await sweepDue(at(61));
    await doneReminder(r.id, "owner", at(62));
    const back = await editReminder(r.id, { due: r.due }, "owner", at(63));
    expect(back).toMatchObject({ status: "open", due: r.due });
    expect(back.notifiedAt).toBe(at(61).toISOString());
    expect(await sweepDue(at(64))).toEqual([]);
  });

  test("a snooze undone (its old time set back) does not announce it again; any other time does", async () => {
    const r = await add("undo snooze");
    await sweepDue(at(61));
    await snoozeReminder(r.id, at(500).toISOString(), "owner", at(62));
    const back = await editReminder(r.id, { due: r.due }, "owner", at(63));
    expect(back).toMatchObject({ status: "open", due: r.due, notifiedAt: at(61).toISOString() });
    expect(back.snoozedFrom).toBeUndefined();
    expect(await sweepDue(at(64))).toEqual([]);
    await snoozeReminder(r.id, at(500).toISOString(), "owner", at(65));
    expect((await editReminder(r.id, { due: at(70).toISOString() }, "owner", at(66))).notifiedAt).toBeUndefined();
    expect((await sweepDue(at(71))).map((x) => x.id)).toEqual([r.id]);
  });

  test("the same instant in another ISO spelling counts as unchanged", async () => {
    const r = await add("spelling");
    await sweepDue(at(61));
    const other = r.due.replace(".000Z", "Z"); // same instant, different text
    expect(other).not.toBe(r.due);
    expect((await editReminder(r.id, { due: other }, "owner", at(62))).notifiedAt).toBe(at(61).toISOString());
  });

  test("edit moves a reminder between a project and global", async () => {
    const r = await add("move");
    expect(await editReminder(r.id, { scope: "global" }, "owner", at(1))).toMatchObject({ scope: "global" });
    expect((await editReminder(r.id, { scope: "project", project: "/work/b" }, "owner", at(2))).project).toBe(projectRootOf("/work/b"));
  });
});

describe("sweepDue", () => {
  test("fires exactly once, writes a reminder.due event and a due history line", async () => {
    const r = await add("ship it");
    expect(await sweepDue(at(30))).toEqual([]);
    const fired = await sweepDue(at(60));
    expect(fired.map((x) => x.id)).toEqual([r.id]);
    expect(await sweepDue(at(90))).toEqual([]);
    const ev = events();
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "reminder.due", project: resolve("/work/a") });
    expect(ev[0].text).toContain("ship it");
    expect(reminderHistory({ id: r.id }).items[0]).toMatchObject({ op: "due", by: "system" });
  });

  test("concurrent sweeps fire once; done, deleted and next-session never fire; global events have null project", async () => {
    await add("concurrent");
    const done = await add("done");
    await doneReminder(done.id, "owner", T0);
    const gone = await add("deleted");
    await removeReminder(gone.id, "owner", T0);
    await add("later", { due: "next-session" });
    await add("global", { scope: "global", project: undefined });
    const results = await Promise.all([sweepDue(at(100)), sweepDue(at(100)), sweepDue(at(100))]);
    expect(results.flat()).toHaveLength(2);
    expect(events().map((e) => e.project).sort()).toEqual([resolve("/work/a"), null]);
  });

  test("snoozed reminders fire at their new time", async () => {
    const r = await add("snz");
    await snoozeReminder(r.id, at(500).toISOString(), "owner", at(1));
    expect(await sweepDue(at(100))).toEqual([]);
    expect((await sweepDue(at(500))).map((x) => x.id)).toEqual([r.id]);
  });
});

describe("markNextSession", () => {
  test("turns that project's and global next-session reminders due, then a sweep fires them", async () => {
    await add("here", { due: "next-session" });
    await add("elsewhere", { due: "next-session", project: "/work/b" });
    await add("everywhere", { due: "next-session", scope: "global", project: undefined });
    expect((await markNextSession(resolve("/work/a"), at(5))).map((r) => r.text)).toEqual(["here", "everywhere"]);
    expect((await sweepDue(at(5))).map((r) => r.text)).toEqual(["here", "everywhere"]);
    expect((await markNextSession(resolve("/work/a"), at(6)))).toEqual([]);
    await appendEvent("sleep.on", null, "", at(7)); // events log is shared and still appendable
  });

  test("marks the reminder as timed by a session start (kept off Telegram) until a snooze or a new time", async () => {
    const r = await add("session only", { due: "next-session" });
    const [marked] = await markNextSession(resolve("/work/a"), at(5));
    expect(marked!.fromNextSession).toBe(true);
    expect((await snoozeReminder(r.id, at(50).toISOString(), "owner", at(6))).fromNextSession).toBeUndefined();
    const s = await add("edited", { due: "next-session" });
    await markNextSession(resolve("/work/a"), at(7));
    expect((await editReminder(s.id, { due: at(60).toISOString() }, "owner", at(8))).fromNextSession).toBeUndefined();
  });
});

describe("one folder in two spellings", () => {
  const foldsCase = statSync(import.meta.path.toUpperCase(), { throwIfNoEntry: false }) !== undefined;

  test.skipIf(!foldsCase)("its reminder is listed, shown and fired for both; another folder gets none", async () => {
    const first = join(home.home, "Projects", "app");
    const other = join(home.home, "other");
    for (const dir of [first, other]) mkdirSync(dir, { recursive: true });
    const second = join(home.home, "projects", "app");
    const r = await addReminder({ text: "either spelling", due: NEXT_SESSION, scope: "project", project: first }, "owner", T0);
    expect((await listReminders({ project: second })).items.map((x) => x.id)).toEqual([r.id]);
    expect(remindersBlock(second)).toContain("either spelling");
    expect((await listReminders({ project: other })).items).toEqual([]);
    expect(remindersBlock(other)).toBe("");
    expect((await markNextSession(second, T0)).map((x) => x.id)).toEqual([r.id]);
  });
});

describe("project root", () => {
  test("a reminder added from a subdirectory is listed and delivered for the repo root", async () => {
    const root = process.cwd(); // the repo has .git here (or above)
    const sub = `${root}/src/reminders`;
    const r = await addReminder({ text: "from sub", due: NEXT_SESSION, scope: "project", project: sub }, "owner", T0);
    expect(r.project).toBe(projectRootOf(sub));
    expect((await listReminders({ project: root })).items.map((x) => x.id)).toContain(r.id);
    expect((await listReminders({ project: sub })).items.map((x) => x.id)).toContain(r.id);
    expect((await markNextSession(projectRootOf(root), T0)).map((x) => x.id)).toContain(r.id);
  });
});
