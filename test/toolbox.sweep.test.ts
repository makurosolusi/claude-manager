import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { archivedByHost, isArchived } from "../src/toolbox/rules.state.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { historyStatePath, recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import type { EventName, HistoryEvent } from "../src/toolbox/store.types.ts";
import { toolboxHost, type ToolboxHostDeps } from "../src/toolbox/toolbox.host.ts";
import { appendRun, runsLog, type RunLine } from "../src/toolbox/toolbox.runs.ts";
import { sweepUnused } from "../src/toolbox/toolbox.sweep.ts";
import type { ToolRunResult } from "../src/toolbox/toolbox.types.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const DAY = 24 * 3600_000;
const START = Date.now();
/** The clock on a day after the tools were made. */
const day = (n: number) => START + n * DAY;
let cwd = "";
let logged: string[] = [];
const log = (line: string) => void logged.push(line);

beforeEach(() => {
  setSystemTime(START);
  cwd = projectDir(ctx.home);
  logged = [];
  makeTool("draft", { cwd });
});
afterEach(() => void setSystemTime());

const ran = (id: string, at: number, over: Partial<RunLine> = {}) =>
  appendRun({ runId: crypto.randomUUID(), id, version: 1, at: new Date(at).toISOString(), phase: "start", verb: "run", ...over });
const record = (id: string, event: EventName, at: number, over: Partial<HistoryEvent> = {}) => {
  const { version, project, sha256, reach } = readHistory(id).events[0]!;
  const by = { agentType: "reviewer", managerId: "m1", agentId: "rev", device: "d" };
  recordHistory(id, (announce) => appendEvent({ id, version, event, by, project, why: "a test", sha256, reach, at: new Date(at).toISOString(), ...over }, announce));
};
const reviewed = (id: string, at = day(0)) => {
  record(id, "tested", at);
  record(id, "reviewed", at);
};
const sweep = (now: number, busy: string[] = []) => sweepUnused({ log, busy: (id) => busy.includes(id), now });
const archived = (id: string) => isArchived(readHistory(id).events);

test("an unreviewed draft goes after 30 days, a reviewed tool after 90, recorded as the host's", () => {
  makeTool("good", { cwd });
  reviewed("good");
  ran("other", day(0));
  expect(sweep(day(30) - 1)).toBe(0);
  expect(sweep(day(30))).toBe(1);
  expect(readHistory("draft").events.at(-1)).toMatchObject({ event: "archived", version: 1, why: "not used for 30 days", by: { agentType: "host" }, at: new Date(day(30)).toISOString() });
  expect(archivedByHost(readHistory("draft").events)).toBe(true);
  expect(sweep(day(90) - 1)).toBe(0);
  expect(sweep(day(90))).toBe(1);
  expect(readHistory("good").events.at(-1)).toMatchObject({ event: "archived", why: "not used for 90 days" });
  expect(sweep(day(500))).toBe(0);
  expect(logged).toEqual([]);
});

test("a newer draft does not shorten the time of a tool with a reviewed version", () => {
  reviewed("draft");
  makeTool("draft", { cwd, code: "2;\n" });
  ran("other", day(0));
  expect(sweep(day(89))).toBe(0);
  expect(sweep(day(90))).toBe(1);
  expect(readHistory("draft").events.at(-1)).toMatchObject({ event: "archived", version: 2 });
});

test("a tool a reviewer once passed keeps its 90 days, whatever came after; its author's own ok gives none", () => {
  for (const id of ["failing", "back", "own"]) makeTool(id, { cwd });
  reviewed("failing");
  record("failing", "tested", day(0), { ok: false });
  reviewed("back");
  record("back", "reviewed", day(0), { ok: false, by: { agentType: "reviewer", managerId: "m1", agentId: "rev2", device: "d" } });
  record("own", "tested", day(0));
  record("own", "reviewed", day(0), { by: readHistory("own").events[0]!.by });
  ran("other", day(0));
  expect(sweep(day(89))).toBe(2);
  expect(["draft", "own", "failing", "back"].map(archived)).toEqual([true, true, false, false]);
  expect(sweep(day(90))).toBe(2);
});

test("a run, a test or any event of its history counts as use", () => {
  makeTool("tested", { cwd });
  makeTool("judged", { cwd });
  ran("other", day(0));
  ran("draft", day(20));
  ran("tested", day(20), { verb: "test" });
  record("judged", "reviewed", day(20), { ok: false });
  expect(sweep(day(49))).toBe(0);
  expect(sweep(day(50))).toBe(3);
});

test("a tool restored today is not swept tomorrow", () => {
  ran("other", day(0));
  expect(sweep(day(40))).toBe(1);
  record("draft", "restored", day(41));
  expect(sweep(day(42))).toBe(0);
  expect(sweep(day(71))).toBe(1);
});

test("without a log, or with one younger than the time, nothing goes", () => {
  expect(sweep(day(500))).toBe(0);
  ran("other", day(480));
  expect(sweep(day(500))).toBe(0);
  expect(sweep(day(510))).toBe(1);
});

test("a damaged line hides what ran before it, so the time counts from the line after", () => {
  ran("other", day(0));
  for (const [i, bad] of ['{"id":"dra', "5", '{"id":"draft","at":"no date"}', '{"at":"2026-01-01T00:00:00.000Z"}'].entries()) {
    appendFileSync(runsLog(), `${bad}\n`);
    expect([bad, sweep(day(500))]).toEqual([bad, 0]);
    ran("other", day(40 + i));
  }
  expect(sweep(day(72))).toBe(0);
  expect(sweep(day(73))).toBe(1);
});

test("a log that was cut to its newer half knows only that half", () => {
  const line = (at: number) => `${JSON.stringify({ runId: "r", id: "other", version: 1, phase: "start", args: "x".repeat(400), at: new Date(at).toISOString() })}\n`;
  writeFileSync(runsLog(), line(day(0)).repeat(1500) + line(day(40)).repeat(1500));
  ran("other", day(41));
  expect(readFileSync(runsLog(), "utf8")).not.toContain(new Date(day(0)).toISOString());
  expect(sweep(day(69))).toBe(0);
  expect(sweep(day(70))).toBe(1);
});

test("a use in the future means the clock jumped, so the tool stays", () => {
  makeTool("ahead", { cwd });
  ran("other", day(0));
  ran("draft", day(100));
  record("ahead", "tested", day(100));
  expect(sweep(day(60))).toBe(0);
});

test("a tool in use, one changed without the app and one with a damaged date stay", () => {
  makeTool("changed", { cwd });
  makeTool("undated", { cwd });
  ran("other", day(0));
  appendFileSync(join(ctx.app, "toolbox", "changed", "history.jsonl"), "\n");
  record("undated", "tested", day(0), { at: "yesterday" });
  expect(sweep(day(60), ["draft"])).toBe(0);
  expect(sweep(day(60))).toBe(1);
  expect(archived("draft")).toBe(true);
  expect(logged).toEqual([]);
});

test("an error for one tool is logged and the others still go", () => {
  symlinkSync(ctx.home, join(ctx.app, "toolbox", "a-link"));
  ran("other", day(0));
  expect(sweep(day(60))).toBe(1);
  expect(logged.join("\n")).toContain("tool a-link");
});

test("an unreadable log or store is logged and nothing goes", () => {
  symlinkSync(join(ctx.home, "elsewhere"), runsLog());
  expect(sweep(day(60))).toBe(0);
  rmSync(runsLog());
  ran("other", day(0));
  writeFileSync(historyStatePath(), "{broken");
  expect(sweep(day(60))).toBe(0);
  expect(logged).toHaveLength(2);
  expect(archived("draft")).toBe(false);
});

const reply: ToolRunResult = { kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] };
const hostWith = (over: Partial<ToolboxHostDeps> = {}) => toolboxHost({ log, sweepMs: { first: 5, every: 10 }, run: async () => reply, ...over });
const tick = () => Bun.sleep(40);

test("the host sweeps soon after its start and again later, and what it put away can be restored", async () => {
  const key = "key-for-tests"; // test-only
  const host = hostWith({ dashboardKey: key });
  try {
    ran("other", day(0));
    await tick();
    expect(archived("draft")).toBe(false);
    setSystemTime(day(31));
    await tick();
    expect(archived("draft")).toBe(true);
    expect(await host.handlers["tools.owner"]({ action: "restore", id: "draft", by: "Ana", key }, { onClose: () => {} })).toEqual({ ok: true });
    await tick();
    expect(archived("draft")).toBe(false);
  } finally {
    host.dispose();
  }
});

test("a stopped host sweeps no more", async () => {
  ran("other", day(0));
  setSystemTime(day(31));
  hostWith().dispose();
  await tick();
  expect(archived("draft")).toBe(false);
});

test("a tool that is running stays", async () => {
  const hold = Promise.withResolvers<void>();
  ran("other", day(0));
  const host = hostWith({ run: async () => (await hold.promise, reply) });
  try {
    permit(["run", "draft", "--"], cwd);
    const running = host.handlers["tools.run"]({ argv: ["run", "draft", "--"], cwd }, { onClose: () => {} });
    await tick();
    setSystemTime(day(200));
    await tick();
    expect(archived("draft")).toBe(false);
    hold.resolve();
    expect(await running).toMatchObject({ exitCode: 0 });
  } finally {
    host.dispose();
  }
});
