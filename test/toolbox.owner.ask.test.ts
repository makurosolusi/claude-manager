import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { lookup } from "../src/policy/policy.toolbox.verbs.ts";
import type { PolicyFs } from "../src/policy/policy.types.ts";
import { toolOffer } from "../src/toolbox/offer.ts";
import { shareAsk } from "../src/toolbox/rules.share.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import type { ToolboxReach } from "../src/toolbox/store.types.ts";
import { toolAsks } from "../src/toolbox/toolbox.asks.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir, reachOf } from "./toolbox.fixture.ts";

// When he is asked again, checked at every door a version goes through: the offer, the guard and the host's start check.

const ctx = useTempHome();
const open = { onClose: () => {} };
const key = "key-for-tests"; // test-only
const READ = reachOf({ project: "read" });
const guardFs = { readText: (file: string) => readFileSync(file, "utf8") } as PolicyFs;
let [a, b, c] = ["", "", ""];
let host: ReturnType<typeof newHost>;
const newHost = () => toolboxHost({ log: () => {}, dashboardKey: key, run: async () => ({ kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }) });

beforeEach(() => {
  [a, b, c] = [projectDir(ctx.home, "alpha"), projectDir(ctx.home, "beta"), projectDir(ctx.home, "gamma")];
  host = newHost();
});

/** A new version made, tested and reviewed in the project `at`. */
async function made(version: number, reach: ToolboxReach = reachOf(), at = a): Promise<void> {
  makeTool("t1", { cwd: at, reach, code: `${version};\n` });
  const { sha256 } = loadVersion("t1", version);
  const by = { agentType: "toolsmith", managerId: "m1", agentId: "smith", device: "d" };
  recordHistory("t1", (announce) => appendEvent({ id: "t1", version, event: "tested", by, project: toolProject(at), why: "a test", sha256, reach, ok: true }, announce));
  const argv = ["review", "t1", "--version", String(version), "--sha", sha256, "--ok", "--why", "read it all"];
  permit(argv, at, { agentId: "rev", agentType: "reviewer", version, sha256, reach });
  expect(await host.handlers["tools.review"]({ argv, cwd: at }, open)).toMatchObject({ ok: true });
}

type Args = Parameters<typeof host.handlers["tools.owner"]>[0];
const say = (action: "approve" | "refuse" | "unanswer" | "archive" | "withdraw", version: number, over: object = {}) =>
  host.handlers["tools.owner"]({ action, id: "t1", version, sha256: loadVersion("t1", version).sha256, by: "Ana", key, ...over } as Args, open);
const ok = { ok: true } as const;
const events = () => readHistory("t1").events;

/** What a third project gets: the version offered, the one the guard picks, and those the host starts. */
async function elsewhere() {
  const runs: number[] = [];
  for (const { version, sha256, reach } of events().filter((e) => e.event === "created")) {
    const argv = ["run", "t1", "--version", String(version), "--"];
    permit(argv, c, { version, sha256, reach });
    if (!("refused" in await host.handlers["tools.run"]({ argv, cwd: c }, open))) runs.push(version);
  }
  const got = lookup("t1", "live", guardFs);
  return { offered: toolOffer(c, "coder").match(/t1 v\d+/g)?.map(String) ?? null, guard: "found" in got && got.found.version, runs };
}
const only = (version: number) => ({ offered: [`t1 v${version}`], guard: version, runs: [version] });
/** Shared with nobody: the guard then names the newest, which the host does not start there. */
const none = (newest: number) => ({ offered: null, guard: newest, runs: [] });
const ask = () => {
  const got = shareAsk(events(), true);
  return got && [got.version, got.answered];
};

test("a version that starts to read the project is asked about, though it stays offline", async () => {
  await made(1);
  await say("approve", 1);
  await made(2, READ);
  expect([await elsewhere(), ask()]).toEqual([only(1), [2, false]]);
  await say("approve", 2);
  expect([await elsewhere(), ask()]).toEqual([only(2), null]);
});

test("a yes does not cover a version another project made; that one needs its own", async () => {
  await made(1);
  await say("approve", 1);
  await made(2, reachOf(), b);
  host = newHost(); // nor does a restart share it
  expect([await elsewhere(), ask()]).toEqual([only(1), [2, false]]);
  expect(toolOffer(b, "coder")).toContain("t1 v2");
  await say("approve", 2);
  expect([await elsewhere(), ask()]).toEqual([only(2), null]);
});

test("a yes covers what the same project makes later, also after another project's version", async () => {
  await made(1);
  await say("approve", 1);
  await made(2, reachOf(), b);
  await made(3);
  expect([await elsewhere(), ask()]).toEqual([only(3), null]);
});

test("a no to one project's version speaks for the other's too", async () => {
  await made(1);
  await say("refuse", 1);
  await made(2, READ, b);
  expect([ask(), toolAsks(() => {})]).toEqual([[2, true], []]);
});

test("undoing a yes stops the sharing and asks again; a later yes shares it again", async () => {
  await made(1);
  await say("approve", 1);
  expect(await say("unanswer", 1)).toEqual(ok);
  expect(events().at(-1)).toMatchObject({ event: "unanswered", version: 1, by: { agentType: "owner", name: "Ana" } });
  host = newHost();
  expect([await elsewhere(), ask(), toolAsks(() => {}).map((t) => t.version)]).toEqual([none(1), [1, false], [1]]);
  await say("approve", 1);
  expect([await elsewhere(), ask()]).toEqual([only(1), null]);
});

test("undoing a no asks again, also about a later version that reaches further", async () => {
  await made(1);
  await say("refuse", 1);
  expect(await say("unanswer", 1)).toEqual(ok);
  expect([await elsewhere(), ask()]).toEqual([none(1), [1, false]]);
  await made(2, READ);
  expect(ask()).toEqual([2, false]);
});

test("undoing a second yes leaves the version shared before it", async () => {
  await made(1);
  await say("approve", 1);
  await made(2, READ);
  await say("approve", 2);
  expect(await say("unanswer", 2)).toEqual(ok);
  expect([await elsewhere(), ask()]).toEqual([only(1), [2, false]]);
});

test("without an answer to undo nothing is recorded; anything but the stored content, or an archived tool, is refused", async () => {
  await made(1);
  const untouched = events().length;
  expect(await say("unanswer", 1)).toEqual(ok);
  expect(events()).toHaveLength(untouched);
  await say("refuse", 1);
  for (let i = 0; i < 2; i++) expect(await say("unanswer", 1)).toEqual(ok);
  await say("approve", 1);
  const before = events().length;
  expect(before).toBe(untouched + 4); // the no, one undo, the yes and the sharing
  for (const over of [{ sha256: "f".repeat(64) }, { sha256: undefined }, { version: 9 }]) {
    const [undo, yes] = [await say("unanswer", 1, over), await say("approve", 1, over)];
    expect(undo).toEqual({ refused: expect.stringContaining("not what is stored") });
    expect(undo).toEqual(yes);
  }
  await expect(say("unanswer", 1, { key: "wrong" })).rejects.toMatchObject({ exitCode: 403 });
  expect(events()).toHaveLength(before);
  await say("archive", 1);
  expect(await say("unanswer", 1)).toEqual({ refused: "tool t1 is archived." });
  expect(events().at(-1)!.event).toBe("archived");
});
