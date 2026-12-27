import { beforeEach, expect, test } from "bun:test";
import { appendFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { isReviewed } from "../src/toolbox/rules.state.ts";
import { SHARING_OPEN } from "../src/toolbox/sharing.gate.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { argvHash, writePermit, type Permit } from "../src/toolbox/toolbox.permit.ts";
import { readRuns, RUNS_MAX_BYTES, runsLog } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, recordEvent, reachOf } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const open = { onClose: () => {} };
const reviewer = { agentId: "rev", agentType: "reviewer" };
let cwd = "";
let host: ReturnType<typeof toolboxHost>;

beforeEach(() => {
  cwd = projectDir(ctx.home);
  host = toolboxHost({ log: () => {}, run: async () => ({ kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }) });
});

const reviews = () => readHistory("t1").events.filter((e) => e.event === "reviewed").map((e) => [e.version, e.ok]);

/** The words of a review, and the hook's permit for them unless `who` is null. */
function review(answer: "--ok" | "--back", who: Partial<Permit> | null = reviewer, version = 1, sha = loadVersion("t1", version).sha256) {
  const argv = ["review", "t1", "--version", String(version), "--sha", sha, answer, "--why", "read it all"];
  if (who) permit(argv, cwd, { version, sha256: loadVersion("t1", version).sha256, ...who });
  return host.handlers["tools.review"]({ argv, cwd }, open);
}

/** Stores the fixture's tool once more, straight into the store, as a version made before the check existed. */
function again(code?: string): void {
  const { version } = makeTool("t1", { cwd, code });
  const { sha256 } = loadVersion("t1", version);
  recordHistory("t1", (announce) => appendEvent({ id: "t1", version, event: "tested", by: { agentType: "toolsmith", managerId: "m1", agentId: "smith", device: "d" }, project: "p", why: "a test", sha256, reach: reachOf(), ok: true }, announce));
}

function propose(code: string) {
  const argv = ["propose", "/tmp/x", "--why", "once more"];
  permit(argv, cwd, { agentId: "other-smith", agentType: "toolsmith" });
  return host.handlers["tools.propose"]({ argv, cwd, manifest: manifestOf("t1") as never, files: { "main.ts": code }, cases: [{ args: ["hi"], exit: 0, stdout: ["hi"] }] }, open);
}

function tested(): void {
  makeTool("t1", { cwd });
  recordEvent("t1", "tested", cwd);
}

test("an independent reviewer's ok is recorded", async () => {
  tested();
  expect(await review("--ok")).toEqual({ id: "t1", version: 1, ok: true });
  expect(reviews()).toEqual([[1, true]]);
  expect(isReviewed(readHistory("t1").events, 1)).toBe(true);
});

test("refused: no permit, no worker, another role, the author, a wrong sha, a stopping host", async () => {
  tested();
  const cases: [ReturnType<typeof review>, string][] = [
    [review("--ok", null), "no permit"],
    [review("--ok", { agentType: "reviewer" }), "only a reviewer worker"],
    [review("--ok", { agentId: "x", agentType: "coder" }), "only a reviewer worker"],
    [review("--ok", { agentId: "smith", agentType: "reviewer" }), "you wrote this content"],
    [review("--ok", reviewer, 1, "f".repeat(64)), "not the sha256"],
  ];
  for (const [reply, why] of cases) expect(await reply).toEqual({ refused: expect.stringContaining(why) });
  host.dispose();
  expect(await review("--ok")).toEqual({ refused: expect.stringContaining("stopping") });
  expect(reviews()).toEqual([]);
});

test("refused without a passed test", async () => {
  makeTool("t1", { cwd });
  expect(await review("--ok")).toEqual({ refused: expect.stringContaining("did not pass or there is none") });
});

test("a back stands for good, for every version with that content", async () => {
  tested();
  again();
  expect(await review("--back")).toMatchObject({ ok: false });
  expect(reviews()).toEqual([[2, false], [1, false]]);
  for (const version of [1, 2]) {
    expect(await review("--ok", { ...reviewer, agentId: "rev2" }, version)).toEqual({ refused: expect.stringContaining("already sent back") });
  }
  // Also when an ok got into the history some other way.
  const { sha256 } = loadVersion("t1", 1);
  recordHistory("t1", (announce) => appendEvent({ id: "t1", version: 1, event: "reviewed", by: { agentType: "reviewer", managerId: "m1", agentId: "rev3", device: "d" }, project: "p", why: "a test", sha256, reach: reachOf(), ok: true }, announce));
  expect(isReviewed(readHistory("t1").events, 1)).toBe(false);
});

test("the author of the same content under another number may not judge it", async () => {
  tested();
  again();
  expect(await review("--ok", { agentId: "smith", agentType: "reviewer" }, 2)).toEqual({ refused: expect.stringContaining("you wrote this content") });
});

test("a tool of another project is not judged, and the answer is the one for a tool that does not exist", async () => {
  tested();
  const elsewhere = projectDir(ctx.home, "other");
  const ask = (id: string, version: number) => {
    const argv = ["review", id, "--version", String(version), "--sha", loadVersion("t1", 1).sha256, "--back", "--why", "read it all"];
    writePermit({ v: 1, session: "s1", managerId: "m1", cwd: elsewhere, verb: "review", argvHash: argvHash(argv), at: new Date().toISOString(), id, version, sha256: loadVersion("t1", 1).sha256, reach: reachOf(), ...reviewer });
    return host.handlers["tools.review"]({ argv, cwd: elsewhere }, open);
  };
  const none = (id: string, version: number) => ({ refused: `no tool ${id} version ${version}; see \`claude-manager tools list\`.` });
  expect(await ask("t1", 1)).toEqual(none("t1", 1));
  expect(await ask("t1", 7)).toEqual(none("t1", 7));
  expect(await ask("nowhere", 1)).toEqual(none("nowhere", 1));
  // Archived or changed from outside: nothing about it is told either.
  recordEvent("t1", "archived", cwd);
  expect(await ask("t1", 1)).toEqual(none("t1", 1));
  appendFileSync(join(ctx.app, "toolbox", "t1", "history.jsonl"), "\n");
  expect(await ask("t1", 1)).toEqual(none("t1", 1));
  expect(reviews()).toEqual([]);
});

test("a verdict stays in its project: the same content made elsewhere is neither marked nor mentioned", async () => {
  tested();
  const home = cwd;
  cwd = projectDir(ctx.home, "other");
  again();
  expect(await review("--back", reviewer, 2)).toMatchObject({ ok: false });
  expect(reviews()).toEqual([[2, false]]);
  cwd = home;
  const { files } = loadVersion("t1", 1);
  expect(await propose(files["main.ts"]!)).toMatchObject({ version: 3 });
  expect(await review("--ok")).toMatchObject({ ok: true });
});

test("content sent back is refused when proposed again; changed content is stored", async () => {
  tested();
  await review("--back");
  const { files } = loadVersion("t1", 1);
  expect(await propose(files["main.ts"]!)).toEqual({ refused: expect.stringContaining("already sent back as t1 v1") });
  expect(await propose("console.log('hi');\n")).toMatchObject({ id: "t1", version: 2 });
});

test("sharing is open, yet a reviewed tool without the owner's yes does not run in another project", async () => {
  expect(SHARING_OPEN).toBe(true);
  tested();
  await review("--ok");
  const run = (at: string) => {
    permit(["run", "t1", "--"], at);
    return host.handlers["tools.run"]({ argv: ["run", "t1", "--"], cwd: at }, open);
  };
  expect(await run(cwd)).toMatchObject({ exitCode: 0 });
  expect(await run(projectDir(ctx.home, "other"))).toEqual({ refused: expect.stringContaining("another project") });
});

test("a run whose log cannot be trimmed at its end still gets one end line", async () => {
  tested();
  const dir = dirname(runsLog());
  host = toolboxHost({ log: () => {}, run: async () => {
    // Full log in a folder that takes no new file: the line is added, the trimming fails.
    appendFileSync(runsLog(), `${" ".repeat(RUNS_MAX_BYTES)}\n`);
    chmodSync(dir, 0o500);
    return { kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] };
  } });
  permit(["run", "t1", "--"], cwd);
  try {
    await expect(host.handlers["tools.run"]({ argv: ["run", "t1", "--"], cwd }, open)).rejects.toThrow("could not record its end");
  } finally {
    chmodSync(dir, 0o700);
  }
  expect(readRuns("t1").filter((l) => l.phase === "end").map((l) => l.ok)).toEqual([true]);
});
