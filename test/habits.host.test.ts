import type { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { addNote } from "../src/brain/brain.memory.ts";
import { mutateGlobal } from "../src/brain/brain.global.store.ts";
import { startHabits } from "../src/habits/habits.host.ts";
import type { OwnRule, Suggestion, SuggestionAct } from "../src/habits/habits.types.ts";
import { createJob } from "../src/jobs/job.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import type { InboxChannel, InboxState } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime(); // the 21st is a Monday
const TEXT = "Buat ringkasan minggu ini";
let db: Database;
beforeEach(() => { db = openTasksDb(join(home.home, "tasks.db")); });

let n = 0;
const wrote = (when: number, o: { text?: string; cwd?: string; channel?: InboxChannel; state?: InboxState } = {}) =>
  db.run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state) VALUES ('m1','p',?,?,?,?,?,?)", [o.cwd ?? "/work/app", o.channel ?? "web", `u${++n}`, o.text ?? TEXT, when, o.state ?? "filed"]);
const mondays = (o: Parameters<typeof wrote>[1] = {}) => [7, 14, 21].forEach((d) => wrote(at(d, 9), o));

function rig(now = at(23, 12)) {
  const h = startHabits({ db, managers: () => [{ id: "m1", brainKey: "-work-app" }], now: () => now, isPrivate: (cwd) => cwd.startsWith("/secret") }).handlers;
  const CTX = {} as never;
  return {
    get: async (unused?: string) => (await h["habits.get"]!(unused ? { unused } : {}, CTX)) as Suggestion | null,
    act: async (id: string, act: SuggestionAct) => ((await h["habits.act"]!({ id, act }, CTX)) as { ok: boolean }).ok,
    rules: async (managerId = "m1") => (await h["habits.rules"]!({ managerId }, CTX)) as OwnRule[],
  };
}

test("his Monday request, ready for the form; nothing is suggested without a habit", async () => {
  expect(await rig().get()).toBeNull();
  mondays();
  expect(await rig().get()).toMatchObject({ kind: "schedule", title: TEXT, rhythm: "weekly", weekday: 1, at: "09:00", project: "/work/app", brief: TEXT });
});

test("only his own live messages count: not old chats read in, dropped ones, a private project, or one with a secret", async () => {
  mondays({ channel: "backfill" });
  mondays({ state: "dropped" });
  mondays({ state: "question" });
  mondays({ cwd: "/secret/plan" });
  mondays({ text: "Cek server dengan kunci sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA sekarang" });
  expect(await rig().get()).toBeNull();
});

test("a schedule that does it already: silence", async () => {
  mondays();
  await createJob({ type: "telegram", agent: "", project: home.home, brief: `${TEXT}!`, schedule: { at: "09:00", days: [1], tz: "UTC" } }, "owner");
  expect(await rig().get()).toBeNull();
});

test("the week's one suggestion: a widget waits for its turn, a no outlives the host, junk is refused", async () => {
  mondays();
  const first = (await rig().get("notes"))!;
  expect(first.kind).toBe("schedule");
  expect(await rig().act("hide:notes", "shown")).toBe(false);
  expect(await rig().act(first.id, "shown")).toBe(true);
  expect(await rig().act(first.id, "close")).toBe(true);
  expect(await rig().get("notes")).toBeNull();
  const nextWeek = rig(at(30, 13));
  expect(await nextWeek.get("notes")).toEqual({ id: "hide:notes", kind: "hide", widget: "notes" });
  expect(await nextWeek.get("../x")).toBeNull();
  expect(nextWeek.act("hide:notes", "yes" as never)).rejects.toThrow("act one of");
  expect(await nextWeek.act("hide:notes", "shown")).toBe(true);
  expect((await rig(at(28, 12)).get("notes"))?.kind).toBe("hide");
});

test("the rules a chat follows are the ones the owner approved, in his words", async () => {
  expect(await rig().rules()).toEqual([]);
  await addNote({ scope: "global", text: "Jawab singkat dan selalu beri saran", actor: "owner", via: "dashboard" });
  await mutateGlobal((b) => { b.seq++; b.items.push({ id: `g${b.seq}`, text: "A guess nobody approved", scope: "global", pinned: false, createdAt: "2026-12-01T00:00:00Z", source: { by: "summarizer" }, uses: 0 }); });
  expect((await rig().rules()).map((r) => r.text)).toEqual(["Jawab singkat dan selalu beri saran"]);
  expect(await rig().rules("gone")).toEqual([]);
});
