import { expect, test } from "bun:test";
import { mergeItems } from "../src/web/lib/palette.sources.ts";
import { needsLists, SNOOZE_DEFAULT_MS, verbItems, type VerbApi, type VerbCtx, type VerbToast } from "../src/web/lib/palette.verbs.ts";

const NOW = new Date("2026-12-19T10:00:00.000Z");
const flush = () => new Promise((r) => setTimeout(r, 0));
const calls: string[] = [];
const toasts: VerbToast[] = [];
const api: VerbApi = {
  remind: async (t, d) => void calls.push(`remind:${t}|${d}`),
  note: async (b) => void calls.push(`note:${b}`),
  runJob: async (id) => { calls.push(`run:${id}`); return `Job ${id} started`; },
  snooze: async (r, at) => void calls.push(`snooze:${r.id}|${at}`),
  sleepOn: async (e) => void calls.push(`sleepOn:${e}`),
  wake: async (e) => void calls.push(`wake:${e}`),
};
const job = (id: string, type: string, brief: string, status = "active") => ({ id, type, brief, agent: type === "telegram" ? "" : "cody", project: "/w/app", status }) as never;
const rem = (id: string, text: string, status = "open") => ({ id, text, status, due: "next-session" }) as never;
const ctx = (over: Partial<VerbCtx> = {}): VerbCtx => ({ now: NOW, jobs: [], reminders: [], sleep: null, mac: false, notify: (t) => toasts.push(t), api, ...over });
const reset = () => { calls.length = 0; toasts.length = 0; };

test("run job: an ask job is found by title, brief or project and named by its title alone; a draft is not offered", () => {
  const ask = { id: "j7", type: "ask", agent: "", title: "News digest", brief: "find the morning headlines", project: "/w/shop", status: "active" };
  const draft = { ...ask, id: "j8", status: "paused", draft: { saved: false, missing: [] } };
  for (const q of ["digest", "headlines", "shop"]) {
    const rows = verbItems(`run job ${q}`, ctx({ jobs: [ask, draft] as never }));
    expect(rows.map((r) => r.label)).toEqual(["Run now: News digest"]);
  }
  expect(verbItems("run job", ctx({ jobs: [draft] as never }))).toEqual([]);
});

test("a plain query makes no verb rows", () => {
  expect(verbItems("overview", ctx())).toEqual([]);
  expect(verbItems("reminders", ctx())).toEqual([]);
});

test("remind: parses the time, shows the shortcut, posts and toasts", async () => {
  reset();
  const [it, ...rest] = verbItems("remind me to call Sam in 2h", ctx());
  expect(rest).toEqual([]);
  expect(it).toMatchObject({ group: "Actions", label: "Remind me: call Sam", shortcut: "Alt+Shift+R" });
  it!.run!();
  await flush();
  expect(calls).toEqual([`remind:call Sam|${new Date(NOW.getTime() + 2 * 3_600_000).toISOString()}`]);
  expect(toasts).toEqual([{ tone: "success", text: expect.stringContaining("Reminder set") }]);
  expect(verbItems("remind me", ctx())).toEqual([]);
});

test("a failed write toasts the reason as a danger", async () => {
  reset();
  const bad = ctx({ api: { ...api, note: async () => { throw new Error("disk full"); } } });
  verbItems("note: buy milk", bad)[0]!.run!();
  await flush();
  expect(toasts).toEqual([{ tone: "danger", text: "Couldn't create the note. Disk full. Try again." }]);
});

test("every verb row says in its own words what failed", async () => {
  const fail = async (): Promise<never> => { throw new Error("disk full"); };
  const broken: VerbApi = { remind: fail, note: fail, runJob: fail, snooze: fail, sleepOn: fail, wake: fail };
  const jobs = [job("j1", "schedule", "nightly report"), job("j2", "telegram", "good morning")];
  const reminders = [rem("r1", "call Sam")];
  const awake = { sleep: null, etag: "e1", blocker: null };
  const asleep = { sleep: { state: "asleep", until: "9999-12-31T00:00:00.000Z" }, etag: "e2", blocker: null } as never;
  const table = [
    ["remind me to call Sam", "set the reminder", {}],
    ["note: buy milk", "create the note", {}],
    ["run job", "run the job", { jobs }],
    ["send now", "send it", { jobs }],
    ["snooze call", "snooze the reminder", { reminders }],
    ["sleep on", "turn sleep mode on", { sleep: awake }],
    ["sleep off", "turn sleep mode off", { sleep: asleep }],
  ] as const;
  for (const [query, what, over] of table) {
    reset();
    verbItems(query, ctx({ ...over, api: broken }))[0]!.run!();
    await flush();
    expect([query, toasts]).toEqual([query, [{ tone: "danger", text: `Couldn't ${what}. Disk full. Try again.` }]]);
  }
});

test("note: with and without text; Mac shortcut uses the option glyphs", async () => {
  reset();
  expect(verbItems("new note", ctx())[0]).toMatchObject({ label: "New note", shortcut: "Alt+Shift+N" });
  const it = verbItems("note: buy milk", ctx({ mac: true }))[0]!;
  expect(it.shortcut).toBe("⌥⇧N");
  it.run!();
  await flush();
  expect(calls).toEqual(["note:buy milk"]);
  expect(toasts[0]).toMatchObject({ tone: "success", text: "Note created." });
});

test("run job lists matching non-telegram jobs; send now lists telegram jobs", async () => {
  reset();
  const jobs = [job("j1", "schedule", "nightly report"), job("j2", "telegram", "good morning"), job("j3", "schedule", "old", "done")];
  expect(verbItems("run job night", ctx({ jobs })).map((i) => i.id)).toEqual(["verb:job:j1"]);
  expect(verbItems("run job", ctx({ jobs })).map((i) => i.id)).toEqual(["verb:job:j1"]);
  expect(verbItems("run job", ctx({ jobs }))[0]!.label).toBe("Run now: Cody · nightly report");
  const send = verbItems("send now", ctx({ jobs }));
  expect(send.map((i) => i.label)).toEqual(["Send now: good morning"]);  send[0]!.run!();
  await flush();
  expect(calls).toEqual(["run:j2"]);
  expect(toasts[0]).toEqual({ tone: "success", text: "Job j2 started" });
});

test("snooze: matches open reminders, uses the typed time or one hour", async () => {
  reset();
  const reminders = [rem("r1", "call Sam"), rem("r2", "pay rent"), rem("r3", "call Bob", "done")];
  const rows = verbItems("snooze call", ctx({ reminders }));
  expect(rows.map((i) => i.id)).toEqual(["verb:snooze:r1"]);
  rows[0]!.run!();
  await flush();
  expect(calls).toEqual([`snooze:r1|${new Date(NOW.getTime() + SNOOZE_DEFAULT_MS).toISOString()}`]);
  reset();
  verbItems("snooze rent in 3h", ctx({ reminders }))[0]!.run!();
  await flush();
  expect(calls).toEqual([`snooze:r2|${new Date(NOW.getTime() + 3 * 3_600_000).toISOString()}`]);
});

test("sleep on / off follow the current state and carry its etag", async () => {
  reset();
  const awake = { sleep: null, etag: "e1", blocker: null };
  const asleep = { sleep: { state: "asleep", until: "9999-12-31T00:00:00.000Z" }, etag: "e2", blocker: null } as never;
  expect(verbItems("sleep", ctx({ sleep: null }))).toEqual([]);
  expect(verbItems("sleep off", ctx({ sleep: awake }))).toEqual([]);
  verbItems("sleep on", ctx({ sleep: awake }))[0]!.run!();
  verbItems("sleep", ctx({ sleep: asleep }))[0]!.run!();
  await flush();
  expect(calls).toEqual(["sleepOn:e1", "wake:e2"]);
  expect(verbItems("sleep on", ctx({ sleep: asleep }))).toEqual([]);
});

test("open telegram goes to the Telegram settings", () => {
  const [it] = verbItems("open telegram", ctx());
  expect(it?.run).toBeUndefined();
  expect(it?.href).toContain("settings/notifications");
  expect(it?.href).toContain("focus=telegram");
});

test("needsLists only for run, send and snooze; verbs lead the merged list", () => {
  expect(["run job x", " send now", "snooze a"].every(needsLists)).toBe(true);
  expect(["remind me x", "note", "sleep", "running"].some(needsLists)).toBe(false);
  const merged = mergeItems("note: hi", [], [], undefined, [], verbItems("note: hi", ctx()));
  expect(merged[0]?.id).toBe("verb:note");
});
