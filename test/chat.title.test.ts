import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import { loadBootState } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { sayingTitles, titleFacts, withTitles } from "../src/server/chat.title.facts.ts";
import { backfillTitles, forkTitle, mergeTitle, renameTitle, resolveChatTitle, titleArgs, TITLE_RANK, type SavedTitle } from "../src/server/chat.title.ts";
import { chatTitle } from "../src/web/lib/workspace.use.ts";
import { useTempHome } from "./test.home.ts";

// test-only: synthetic records, sessions and prompts in a temp HOME; no real logs, no host process.
const home = useTempHome();
const CREATED = "2026-12-09T12:00:00Z"; // midday UTC: the same local day in every zone from -11 to +11
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: "c-1", cwd: "/w/nguirim", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: CREATED, lastEventAt: null, pid: null, exit: null, restarts: [], ...over,
});
const FALLBACK = "nguirim · 2026-12-09";

describe("resolveChatTitle priority", () => {
  test("owner rename > stored session name with a topic > first real prompt > project and date", () => {
    const facts = { sessionTitle: "Invoice export bug", firstPrompt: "fix the invoice export please" };
    expect(resolveChatTitle(rec({ name: "Billing" }), facts)).toEqual({ title: "Billing", rank: TITLE_RANK.rename });
    expect(resolveChatTitle(rec(), facts)).toEqual({ title: "Invoice export bug", rank: TITLE_RANK.sessionName });
    expect(resolveChatTitle(rec(), { firstPrompt: facts.firstPrompt })).toEqual({ title: "fix the invoice export please", rank: TITLE_RANK.prompt });
    expect(resolveChatTitle(rec())).toEqual({ title: FALLBACK, rank: TITLE_RANK.fallback });
  });

  test("the fallback is the one the page shows for an untitled record, also for a chat started in a subfolder", () => {
    const sub = rec({ cwd: "/w/nguirim/web" });
    expect(resolveChatTitle(sub).title).toBe("web · 2026-12-09");
    expect(chatTitle(sub)).toBe(resolveChatTitle(sub).title);
  });

  test("the automatic session name (\"manager <project>\", a fork of it) has no topic and never counts", () => {
    const auto = "manager nguirim";
    expect(resolveChatTitle(rec({ sessionName: auto }), { sessionTitle: auto, firstPrompt: "add login" })).toEqual({ title: "add login", rank: TITLE_RANK.prompt });
    expect(resolveChatTitle(rec({ sessionName: `${auto} (fork)` }), { sessionTitle: `${auto} (fork)` }).rank).toBe(TITLE_RANK.fallback);
    // a name generated with a topic gives that topic
    expect(resolveChatTitle(rec({ sessionName: `${auto}: Remotes redesign (fork)` }))).toEqual({ title: "Remotes redesign", rank: TITLE_RANK.sessionName });
  });

  test("a hand-over brief is no prompt; a long prompt is one line of at most 80 characters, cut at a word", () => {
    expect(resolveChatTitle(rec(), { firstPrompt: "You are now the manager of the nguirim project." }).rank).toBe(TITLE_RANK.fallback);
    const t = resolveChatTitle(rec(), { firstPrompt: `line one\n${"word ".repeat(40)}` }).title;
    expect(t).toBe(`line one ${"word ".repeat(13)}word…`);
    expect(Array.from(t).length).toBeLessThanOrEqual(80);
    expect(resolveChatTitle(rec(), { firstPrompt: "x".repeat(200) }).title).toBe(`${"x".repeat(79)}…`);
  });
});

describe("a title that says nothing", () => {
  test("\"baru\" gives way to what he asked for next, whatever its source; a name he gave never does", () => {
    const ask = { title: "Rapikan halaman masuk", rank: TITLE_RANK.prompt } as const;
    for (const titleRank of [TITLE_RANK.sessionName, TITLE_RANK.prompt]) {
      const r = rec({ title: "baru", titleRank });
      expect(mergeTitle(r, ask)).toBe(true);
      expect(r).toMatchObject({ title: ask.title, titleRank: ask.rank });
      expect(mergeTitle(r, { title: "lanjut", rank: TITLE_RANK.sessionName })).toBe(false); // and never back
    }
    const named = rec({ name: "baru", title: "baru", titleRank: TITLE_RANK.rename });
    expect(mergeTitle(named, ask)).toBe(false);
    expect(resolveChatTitle(named, { firstPrompt: ask.title })).toEqual({ title: "baru", rank: TITLE_RANK.rename });
    expect(resolveChatTitle(rec(), { sessionTitle: "Lanjut", firstPrompt: ask.title })).toEqual({ ...ask });
    expect(resolveChatTitle(rec(), { firstPrompt: "baru" })).toEqual({ title: "baru", rank: TITLE_RANK.prompt }); // nothing better was said yet
  });

  test("the first message that says something is read from the DB, for an open chat and for one in the history", async () => {
    const db = openDb();
    db.run("INSERT INTO sessions (id, title) VALUES ('c-1', NULL), ('c-2', 'test')");
    for (const [i, [id, text]] of [["c-1", "baru"], ["c-1", "lanjut"], ["c-1", "Rapikan halaman masuk"], ["c-1", "Ganti warna"], ["c-2", "ok"]].entries()) {
      db.run("INSERT INTO prompts (uuid, session_id, ts, text) VALUES (?, ?, ?, ?)", [`u${i}`, id!, `2026-12-20T08:0${i}:00Z`, text!]);
    }
    const saved: SavedTitle[] = [];
    const [row] = await withTitles(db, [rec({ title: "baru", titleRank: TITLE_RANK.prompt })], async (_id, t) => void saved.push(t), true);
    expect(row!.title).toBe("Rapikan halaman masuk");
    expect(saved).toEqual([{ title: "Rapikan halaman masuk", rank: TITLE_RANK.prompt }]);
    expect([...sayingTitles(db, [{ id: "c-1", title: "baru" }, { id: "c-2", title: "test" }, { id: "c-3", title: "Halaman depan" }])]).toEqual([["c-1", "Rapikan halaman masuk"]]);
    db.close();
  });
});

describe("a filed request retitles the chat", () => {
  const next = { title: "Add dark mode to settings", rank: TITLE_RANK.prompt } as const;
  test("replaces an old prompt-ranked junk title and a fallback, never the owner's rename", () => {
    const junk = rec({ title: "Relayed by the laptop manager. Owner order: fix it", titleRank: TITLE_RANK.prompt });
    expect(mergeTitle(junk, next)).toBe(true);
    expect(junk.title).toBe(next.title);
    const plain = rec({ title: FALLBACK, titleRank: TITLE_RANK.fallback });
    expect(mergeTitle(plain, next)).toBe(true);
    const renamed = rec({ title: "Billing", titleRank: TITLE_RANK.rename });
    expect(mergeTitle(renamed, next)).toBe(false);
    expect(renamed.title).toBe("Billing");
  });
});

describe("mergeTitle", () => {
  test("an empty value never overwrites a title, nor does a lower-priority one; equal or higher priority does", () => {
    const r = rec({ title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
    expect(mergeTitle(r, { title: "   ", rank: TITLE_RANK.rename })).toBe(false);
    expect(mergeTitle(r, { title: "fix the invoice", rank: TITLE_RANK.prompt })).toBe(false);
    expect(mergeTitle(r, { title: FALLBACK, rank: TITLE_RANK.fallback })).toBe(false);
    expect(r).toMatchObject({ title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
    expect(mergeTitle(r, { title: "Invoice export", rank: TITLE_RANK.sessionName })).toBe(true);
    expect(mergeTitle(r, { title: "Billing", rank: TITLE_RANK.rename })).toBe(true);
    expect(r).toMatchObject({ title: "Billing", titleRank: TITLE_RANK.rename });
  });

  test("rename sets the top title; clearing it hands the title back to the next source", () => {
    const r = rec({ sessionName: "manager nguirim", title: FALLBACK, titleRank: TITLE_RANK.fallback });
    renameTitle(r, "Billing");
    expect(r).toMatchObject({ name: "Billing", title: "Billing", titleRank: TITLE_RANK.rename });
    renameTitle(r, null);
    expect(r).not.toHaveProperty("name");
    expect(r).toMatchObject({ title: FALLBACK, titleRank: TITLE_RANK.fallback });
  });

  test("a fork starts with its parent's title, found by the parent's live session id", () => {
    const parent = rec({ id: "p-1", sessionId: "s-live", title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
    expect(forkTitle([parent], "s-live")).toEqual({ title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
    expect(forkTitle([parent], "outside-session")).toEqual({});
  });

  test("the title verb takes 1-200 characters and ranks 2-4 only", () => {
    expect(titleArgs({ title: " Invoice ", rank: 3 })).toEqual({ title: "Invoice", rank: 3 });
    expect(titleArgs({ title: "x", rank: 4, dropPrompt: true })).toEqual({ title: "x", rank: 4, dropPrompt: true });
    for (const bad of [{ title: "", rank: 3 }, { title: "x".repeat(201), rank: 3 }, { title: "x", rank: 1 }, { title: "x", rank: "2" }, { title: "x", rank: 3, dropPrompt: true }, { title: "x", rank: 4, dropPrompt: 1 }]) {
      expect(() => titleArgs(bad)).toThrow(CliError);
    }
  });
});

describe("backfill at host state load", () => {
  test("titles old chats once; a second load and a titled record stay as they were", () => {
    const managers = [rec({ id: "a" }), rec({ id: "b", name: "Billing" }), rec({ id: "c", title: "Kept", titleRank: TITLE_RANK.prompt })];
    expect(backfillTitles(managers)).toBe(2);
    const once = structuredClone(managers);
    expect(backfillTitles(managers)).toBe(0);
    expect(managers).toEqual(once);
    expect(managers.map((m) => [m.title, m.titleRank])).toEqual([[FALLBACK, 4], ["Billing", 1], ["Kept", 3]]);
  });

  test("loadBootState backfills a state file written before titles existed, the same on every load", () => {
    mkdirSync(dirname(hostStatePath()), { recursive: true });
    writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers: [rec({ id: "old" })], pins: {} }));
    const first = loadBootState().managers[0]!;
    expect(first).toMatchObject({ title: FALLBACK, titleRank: TITLE_RANK.fallback });
    expect(loadBootState().managers[0]).toEqual(first);
  });
});

describe("titles from the analytics DB", () => {
  let db: Database;
  let n = 0;
  beforeEach(() => {
    db = openDb(join(home.home, `t${++n}.db`));
  });
  const session = (id: string, title: string | null = null) => db.run("INSERT INTO sessions (id, project_cwd, title, first_ts, last_ts) VALUES (?, '/w/nguirim', ?, ?, ?)", [id, title, CREATED, CREATED]);
  const prompt = (id: string, sec: number, text: string | null, agent: string | null = null) =>
    db.run("INSERT INTO prompts (uuid, session_id, agent_id, ts, text) VALUES (?, ?, ?, ?, ?)", [`u${++n}`, id, agent, `2026-12-09T12:00:${String(sec).padStart(2, "0")}Z`, text]);

  test("the first real owner prompt skips command, caveat, system lines, host notes, workers and unstored text", () => {
    session("s1");
    prompt("s1", 1, "<command-name>/clear</command-name>");
    prompt("s1", 2, "\n<local-command-caveat>Caveat: generated by a command</local-command-caveat>");
    prompt("s1", 3, "<system-reminder>x</system-reminder>");
    prompt("s1", 4, "[claude-manager] Approval ab12: your worker w1 asks to run the request below.");
    prompt("s1", 5, null);
    prompt("s1", 6, "worker brief", "agent-1");
    prompt("s1", 7, "fix the invoice export");
    prompt("s1", 8, "and then the totals");
    expect(titleFacts(db, ["s1", "missing"]).get("s1")).toEqual({ sessionTitle: null, firstPrompt: "fix the invoice export" });
    expect(titleFacts(db, ["missing"]).size).toBe(0);
  });

  test("list rows get the resolved title; only a better one is saved, and a refresh with no facts keeps it", async () => {
    session("c-1");
    prompt("c-1", 1, "fix the invoice export");
    const saved: [string, SavedTitle][] = [];
    const save = async (id: string, t: SavedTitle) => void saved.push([id, t]);
    const [row] = await withTitles(db, [rec()], save, true);
    expect(row).toMatchObject({ title: "fix the invoice export", titleRank: TITLE_RANK.prompt });
    expect(saved).toEqual([["c-1", { title: "fix the invoice export", rank: TITLE_RANK.prompt }]]);
    // the host record now has it; a later refresh where the DB lost the prompt neither empties nor lowers it
    db.run("DELETE FROM prompts");
    const [again] = await withTitles(db, [row!], save, true);
    expect(again!.title).toBe("fix the invoice export");
    expect(saved).toHaveLength(1);
  });

  test("prompts are read only for chats still untitled or titled by folder and day", async () => {
    const asked: string[] = [];
    const spy = spyOn(db, "query").mockImplementation(((sql: string) => (asked.push(sql), Object.getPrototypeOf(db).query.call(db, sql))) as never);
    try {
      await withTitles(db, [rec({ title: "Invoice export bug", titleRank: TITLE_RANK.sessionName }), rec({ id: "c-2", title: "fix it", titleRank: TITLE_RANK.prompt })], async () => {}, true);
      expect(asked.some((q) => q.includes("FROM prompts"))).toBe(false);
      await withTitles(db, [rec({ id: "c-3", title: FALLBACK, titleRank: TITLE_RANK.fallback })], async () => {}, true);
      expect(asked.some((q) => q.includes("FROM prompts"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  test("with \"Keep prompt text\" off no prompt is read or titled, and a saved prompt title is replaced", async () => {
    session("c-1");
    prompt("c-1", 1, "secret customer payroll");
    const saved: [string, SavedTitle][] = [];
    const save = async (id: string, t: SavedTitle) => void saved.push([id, t]);
    const [fresh] = await withTitles(db, [rec()], save, false);
    expect(fresh).toMatchObject({ title: FALLBACK, titleRank: TITLE_RANK.fallback });
    const [old] = await withTitles(db, [rec({ id: "c-1", title: "secret customer payroll", titleRank: TITLE_RANK.prompt })], save, false);
    expect(old).toMatchObject({ title: FALLBACK, titleRank: TITLE_RANK.fallback });
    expect(saved.at(-1)).toEqual(["c-1", { title: FALLBACK, rank: TITLE_RANK.fallback, dropPrompt: true }]);
    expect(JSON.stringify(saved)).not.toContain("secret");
    // turned on again, the prompt may title the chat again
    expect((await withTitles(db, [old!], save, true))[0]!.title).toBe("secret customer payroll");
  });

  test("after a /clear the chat keeps its first session's facts; failed saves are logged once per call, the rows still titled", async () => {
    session("c-1", "Invoice export bug");
    session("s-new", "Something else");
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const rows = await withTitles(db, [rec({ sessionId: "s-new" }), rec({ id: "c-2" })], async () => { throw new Error("unknown verb"); }, true);
      expect(rows.map((r) => r.title)).toEqual(["Invoice export bug", FALLBACK]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]![0]).toBe("chat titles not saved for 2 chat(s), first manager c-1: unknown verb");
    } finally {
      warn.mockRestore();
    }
  });
});
