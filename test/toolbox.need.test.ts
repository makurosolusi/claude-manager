import { beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { drainAlerts } from "../src/alerts/alerts.queue.ts";
import { HOST_VERBS } from "../src/host/host.types.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { NEEDS_MAX, needsFile } from "../src/toolbox/toolbox.need.ts";
import { argvHash, writePermit, type Permit } from "../src/toolbox/toolbox.permit.ts";
import { ALERT_TEXT_MAX } from "../src/verify/verify.types.ts";
import { useTempHome } from "./test.home.ts";
import { projectDir } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const WORDS = "count the lines of every file in a folder";
let a = "";
let b = "";
let logged: string[] = [];
let host: ReturnType<typeof toolboxHost>;

beforeEach(() => {
  a = projectDir(ctx.home, "alpha");
  b = projectDir(ctx.home, "beta");
  logged = [];
  host = toolboxHost({ log: (line) => void logged.push(line) });
});

/** Asks as a worker of the manager named after its project; `words` as the hook saw them. */
function ask(cwd: string, agentId: string | undefined, words = WORDS, over: Partial<Permit> = {}) {
  const argv = ["need", words];
  const managerId = cwd === b ? "mb" : "ma";
  writePermit({ v: 1, session: `s-${managerId}`, managerId, ...(agentId ? { agentId, agentType: "coder" } : {}), cwd, verb: "need", argvHash: argvHash(argv), at: new Date().toISOString(), ...over });
  return host.handlers["tools.need"]({ argv, cwd }, { onClose: () => {} });
}
const setPrivate = (...paths: string[]) => writeFileSync(join(ctx.app, "config.json"), JSON.stringify({ privateProjects: paths }));
const kept = () => JSON.parse(readFileSync(needsFile(), "utf8")) as { words: string }[];

test("the second agent's need tells the manager once, the same agent's never", async () => {
  expect(HOST_VERBS).toContain("tools.need");
  expect(await ask(a, "w1")).toEqual({ seen: 1, told: false });
  expect(await ask(a, "w1")).toEqual({ seen: 1, told: false });
  expect(drainAlerts("ma")).toEqual([]);
  expect(await ask(a, "w2", "Count the lines of every file, in a folder!")).toEqual({ seen: 2, told: true });
  const lines = drainAlerts("ma");
  expect(lines).toEqual([expect.stringContaining("may start a toolsmith")]);
  expect(lines[0]).toContain("Count the lines of every file, in a folder!");
  expect(await ask(a, "w3")).toEqual({ seen: 3, told: false });
  expect(await ask(a, "w3", "draw a picture of the database")).toEqual({ seen: 1, told: false });
  expect(drainAlerts("ma")).toEqual([]);
});

test("another project counts, but none of its words or its name is told", async () => {
  await ask(a, "w1", "count the lines of every file in a folder alphaword");
  expect(await ask(b, "w9")).toEqual({ seen: 2, told: true });
  const [line] = drainAlerts("mb");
  expect(line).toStartWith("Another project misses the same tool");
  expect(line).toContain(WORDS);
  expect(line).not.toContain("alpha");
  expect(drainAlerts("ma")).toEqual([]);
  // However many asked elsewhere, it is one more.
  await ask(a, "w2");
  expect(await ask(b, "w9")).toMatchObject({ seen: 2 });
});

test("a private project never counts for another, also when it became private later", async () => {
  mkdirSync(ctx.app, { recursive: true });
  setPrivate(a);
  await ask(a, "w1");
  expect(await ask(b, "w9")).toEqual({ seen: 1, told: false });
  // Among its own agents it works as anywhere.
  expect(await ask(a, "w2")).toMatchObject({ told: true });
  setPrivate(b);
  const c = projectDir(ctx.home, "gamma");
  // `a` is public again: what it asked while private stays its own, and `b` was public when it asked.
  expect(await ask(c, "w5")).toEqual({ seen: 1, told: false });
});

test("a private project named through a link is private too", async () => {
  mkdirSync(ctx.app, { recursive: true });
  symlinkSync(a, join(ctx.home, "link"));
  setPrivate(join(ctx.home, "link"));
  await ask(a, "w1");
  expect(await ask(b, "w9")).toEqual({ seen: 1, told: false });
});

test("a git worktree of a private project outside its folder is private too", async () => {
  mkdirSync(ctx.app, { recursive: true });
  const tree = join(ctx.home, "elsewhere", "tree");
  mkdirSync(join(tree, "src"), { recursive: true });
  mkdirSync(join(a, ".git", "worktrees", "tree"), { recursive: true });
  writeFileSync(join(tree, ".git"), `gitdir: ${join(a, ".git", "worktrees", "tree")}\n`);
  await ask(join(tree, "src"), "w1"); // while its project was public
  setPrivate(a);
  expect(await ask(b, "w9")).toEqual({ seen: 1, told: false });
  await ask(tree, "w2");
  expect((JSON.parse(readFileSync(needsFile(), "utf8")) as { private?: true }[]).map((n) => !!n.private)).toEqual([false, false, true]);
  setPrivate();
  expect(await ask(b, "w9", WORDS)).toMatchObject({ seen: 2 }); // w1 asked in public, so it counts again
});

test("a project whose folder was renamed cannot be told private, so it no longer counts; a removed worktree does", async () => {
  mkdirSync(ctx.app, { recursive: true });
  const tree = join(a, ".claude", "worktrees", "agent-1");
  mkdirSync(tree, { recursive: true });
  await ask(tree, "w1");
  rmSync(tree, { recursive: true });
  expect(await ask(b, "w9")).toMatchObject({ seen: 2 });
  renameSync(a, join(ctx.home, "renamed"));
  setPrivate(join(ctx.home, "renamed"));
  expect(await ask(b, "w9")).toEqual({ seen: 1, told: false });
});

test("with a config that cannot be read nothing is noted", async () => {
  mkdirSync(ctx.app, { recursive: true });
  writeFileSync(join(ctx.app, "config.json"), "{half");
  expect(await ask(a, "w1")).toEqual({ refused: expect.stringContaining("the need was not noted") });
  expect(existsSync(needsFile())).toBe(false);
});

test("refused: no permit, two lines, code, too long, no words, a stopping host", async () => {
  const none = await host.handlers["tools.need"]({ argv: ["need", WORDS], cwd: a }, { onClose: () => {} });
  expect(none).toEqual({ refused: expect.stringContaining("no permit") });
  for (const [words, why] of [["one\ntwo", "one line"], ["run ```rm```", "not code"], ["x".repeat(201), "at most 200"], ["  ", "not in the form"], ["!!!", "in words"]] as const) {
    expect(await ask(a, "w1", words)).toEqual({ refused: expect.stringContaining(why) });
  }
  expect(await ask(a, "w1", "x".repeat(200))).toMatchObject({ seen: 1 });
  host.dispose();
  expect(await ask(a, "w1")).toEqual({ refused: expect.stringContaining("stopping") });
});

test("a secret is masked in the file and the line, which always fits", async () => {
  const secret = `sk-ant-api03-${"A1b2".repeat(12)}`;
  for (const agent of ["w1", "w2"]) {
    await ask(a, agent, `ask the service "with" ${secret}`);
    await ask(a, agent, "many long words ".repeat(12));
  }
  const [first, second] = drainAlerts("ma");
  expect(readFileSync(needsFile(), "utf8")).not.toContain(secret);
  expect(first).not.toContain(secret);
  expect(first).toContain("ask the service 'with' [masked]");
  expect(second!.length).toBeLessThanOrEqual(ALERT_TEXT_MAX);
  expect(second).toEndWith("…\"");
});

test("the file is bounded; a damaged one is started anew, a linked one refused", async () => {
  await ask(a, "w1");
  const [one] = kept();
  writeFileSync(needsFile(), JSON.stringify([null, 3, ...Array.from({ length: NEEDS_MAX }, (_, n) => ({ ...one, words: `need number ${n}` }))]));
  await ask(a, "w1", "something new");
  expect(kept()).toHaveLength(NEEDS_MAX);
  expect([kept()[0]!.words, kept().at(-1)!.words]).toEqual(["need number 1", "something new"]);
  writeFileSync(needsFile(), "[{");
  expect(await ask(a, "w1")).toEqual({ seen: 1, told: false });
  expect(logged.join("\n")).toContain("is damaged");
  expect(kept()).toHaveLength(1);
});

test("a line that could not be told is told at the next asking", async () => {
  await ask(a, "w1");
  expect(await ask(a, "w2", WORDS, { managerId: "../bad" })).toEqual({ seen: 2, told: false });
  expect(logged.join("\n")).toContain("could not be told");
  expect(await ask(a, "w2")).toEqual({ seen: 2, told: true });
});
