import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runMemoryEval, type MemoryEvalResult } from "../src/eval/memory.eval.ts";
import { todayEngine } from "../src/eval/memory.eval.today.ts";
import { parseQuestions, type Engine } from "../src/eval/memory.eval.types.ts";
import { ChatIndex, chatsDbPath } from "../src/search/search.index.ts";
import { SAID_START } from "../src/search/search.said.ts";
import { QUESTIONS_FILE, writeFixtureNotes } from "./fixtures/memory-eval/fixture.ts";

const ROOT = join(import.meta.dir, "..");
const root = mkdtempSync(join(tmpdir(), "memory-eval-"));
const home = join(root, "home");
const project = join(root, "project");
const before = process.env.CLAUDE_MANAGER_HOME;

beforeAll(async () => {
  process.env.CLAUDE_MANAGER_HOME = home;
  mkdirSync(project);
  mkdirSync(join(root, "other"));
  await writeFixtureNotes(project);
});
afterAll(() => {
  if (before === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(root, { recursive: true, force: true });
});

const script = (...args: string[]) => {
  const run = Bun.spawnSync([process.execPath, join(ROOT, "scripts/memory.eval.ts"), ...args], { cwd: ROOT, env: process.env });
  return { code: run.exitCode, out: run.stdout.toString(), err: run.stderr.toString() };
};
/** Every file of the home with its content: a search that counts a use changes one. */
const snapshot = async () => {
  const files = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: home, dot: true }));
  return Promise.all(files.sort().map(async (f) => [f, await Bun.file(join(home, f)).text()]));
};

test("the set is half cross-language and its documents exist", async () => {
  const questions = parseQuestions(await Bun.file(QUESTIONS_FILE).text(), QUESTIONS_FILE);
  expect(questions.length).toBe(20);
  expect(questions.every((q) => q.wordings.length > 0 && q.wordings.length <= 6)).toBe(true);
  for (const w of questions.flatMap((q) => q.want)) {
    if (w.source === "document") expect(await Bun.file(join(ROOT, w.ref)).exists()).toBe(true);
  }
});

test("today's search reaches its floor on the fixture and records no use", async () => {
  const stored = await snapshot();
  const run = script("--set", QUESTIONS_FILE, "--engine", "today", "--project", project, "--home", home, "--json");
  expect(run.err).toBe("");
  const result = JSON.parse(run.out) as MemoryEvalResult;
  expect(result.questions).toBe(20);
  expect(result.hitAt5).toBeGreaterThanOrEqual(0.3);
  expect(result.missed).toContain("q14"); // documents are not searched today
  expect(run.out).not.toContain("tersendat");
  expect(await snapshot()).toEqual(stored);
});

test("today's search also finds what was said in a chat", async () => {
  const index = ChatIndex.open(chatsDbPath());
  index.add({ session: "s1", path: "s1.jsonl", inode: 1, cwd: project, from: 0 }, 1, SAID_START,
    [{ id: "m1", near: null, role: "user", ts: Date.UTC(2026, 0, 1), text: "the kettle whistles at noon" }]);
  index.close();
  const ask = { id: "c", q: "kettle whistles", lang: "en" as const, wordings: [], want: [{ source: "chat" as const, ref: "s1/m1" }] };
  expect((await runMemoryEval(todayEngine({ cwd: project }), [ask])).hitAt1).toBe(1);
  expect((await runMemoryEval(todayEngine({ cwd: project, chatFolder: project }), [ask])).hitAt1).toBe(1);
  expect((await runMemoryEval(todayEngine({ cwd: project, chatFolder: join(root, "other") }), [ask])).hitAt1).toBe(0);
});

test("metrics count the place of the first wanted hit", async () => {
  const places: Record<string, number> = { a: 1, b: 2, c: 6, d: 0 };
  const engine: Engine = {
    name: "fake",
    search: async ({ id }) => Array.from({ length: 6 }, (_, i) => ({ source: "note" as const, ref: i + 1 === places[id] ? "yes" : `no${i}` })),
  };
  const ask = Object.keys(places).map((id) => ({ id, q: id, lang: "en" as const, wordings: [], want: [{ source: "note" as const, ref: "yes" }] }));
  const r = await runMemoryEval(engine, ask);
  expect([r.hitAt1, r.hitAt5]).toEqual([0.25, 0.5]);
  expect(r.mrr).toBeCloseTo((1 + 1 / 2 + 1 / 6) / 4);
  expect(r.missed).toEqual(["c", "d"]);
  expect(r.ms.p95).toBeGreaterThanOrEqual(r.ms.p50);
  expect(r.rss.peak).toBeGreaterThanOrEqual(r.rss.rest);
});

test("a bad line is named by number without its content", () => {
  const good = JSON.stringify({ id: "a", q: "x", lang: "en", wordings: [], want: [{ source: "note", ref: "g1" }] });
  expect(() => parseQuestions(`${good}\n{secretword`, "set.jsonl")).toThrow("set.jsonl line 2: not valid JSON");
  expect(() => parseQuestions(`${good}\n${good}`, "set.jsonl")).toThrow("line 2: id a is used twice");
  expect(() => parseQuestions(good.replace('"en"', '"fr"'), "set.jsonl")).toThrow("line 1: lang");
});

test("the script says what is wrong with its input", () => {
  const missing = script("--set", join(root, "none.jsonl"), "--engine", "today", "--home", home);
  expect(missing.code).toBe(1);
  expect(missing.err).toContain("no question set at");
  expect(script("--set", QUESTIONS_FILE, "--engine", "nope").err).toContain("unknown engine nope");
});
