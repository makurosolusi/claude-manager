import { beforeEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { toolOffer } from "../src/toolbox/offer.ts";
import { shareAsk } from "../src/toolbox/rules.share.ts";
import { HOST_ACTOR,liveVersion } from "../src/toolbox/rules.state.ts";
import { appendEvent, readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import type { EventName, HistoryEvent, ToolboxReach } from "../src/toolbox/store.types.ts";
import { toolAsks } from "../src/toolbox/toolbox.asks.ts";
import { recordHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolProject } from "../src/toolbox/toolbox.host.checks.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir, reachOf } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const open = { onClose: () => {} };
const key = "key-for-tests"; // test-only
const site = (...hosts: string[]) => reachOf({ network: true, hosts });
let cwd = "";
let logged: string[] = [];
let host: ReturnType<typeof newHost>;
const log = (line: string) => void logged.push(line);
const newHost = () => toolboxHost({ log, dashboardKey: key, run: async () => ({ kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }) });

beforeEach(() => {
  cwd = projectDir(ctx.home);
  logged = [];
  host = newHost();
});

const history = (id = "t1") => readHistory(id).events;
/** What was decided and shared, in order. */
const decided = (id = "t1") => history(id).filter((e) => e.event === "approved" || e.event === "shared").map((e) => `v${e.version} ${e.event === "shared" ? "shared" : e.ok ? "yes" : "no"}`);
const live = () => liveVersion(history(), true);
const asked = () => toolAsks(log).map((a) => `${a.id} v${a.version}`);

function record(event: EventName, version: number, id = "t1", over: Partial<HistoryEvent> = {}): void {
  const { sha256, reach } = history(id).find((e) => e.event === "created" && e.version === version)!;
  const by = { agentType: "reviewer", managerId: "m1", agentId: "rev", device: "d" };
  recordHistory(id, (announce) => appendEvent({ id, version, event, by, project: toolProject(cwd), why: "a test", sha256, reach, ok: true, ...over }, announce));
}

/** A new version, tested; the review goes through the host, as that is where a covered version gets shared. */
async function made(version: number, { reach = reachOf(), reviewed = true, id = "t1" }: { reach?: ToolboxReach; reviewed?: boolean; id?: string } = {}): Promise<void> {
  makeTool(id, { cwd, reach, code: `${version};\n` });
  record("tested", version, id);
  if (!reviewed) return;
  const { sha256 } = loadVersion(id, version);
  const argv = ["review", id, "--version", String(version), "--sha", sha256, "--ok", "--why", "read it all"];
  permit(argv, cwd, { agentId: "rev", agentType: "reviewer", version, sha256, reach });
  expect(await host.handlers["tools.review"]({ argv, cwd }, open)).toMatchObject({ ok: true });
}

type Args = Parameters<typeof host.handlers["tools.owner"]>[0];
const send = (args: object) => host.handlers["tools.owner"]({ id: "t1", by: "Ana", key, ...args } as Args, open);
const say = (action: "approve" | "refuse", version: number, over: object = {}) => send({ action, version, sha256: loadVersion("t1", version).sha256, ...over });
const ok = { ok: true } as const;
const no = (why = "") => ({ refused: expect.stringContaining(why) });

test("a reviewed tool is asked about; his yes shares it once, with the stored reach, and ends the asking", async () => {
  const reach = site("a.example");
  await made(1, { reach });
  expect(toolAsks(log)).toEqual([{ id: "t1", version: 1, sha256: loadVersion("t1", 1).sha256, reach, purpose: { en: "Prints its words (t1)", id: "Mencetak kata" }, project: toolProject(cwd), at: history().at(-1)!.at }]);
  expect(live()).toBeNull();
  for (let i = 0; i < 2; i++) expect(await say("approve", 1, { reach: site("evil.example") })).toEqual(ok);
  expect(decided()).toEqual(["v1 yes", "v1 shared"]);
  const [yes, shared] = history().slice(-2);
  expect(yes).toMatchObject({ reach, by: { agentType: "owner", name: "Ana" } });
  expect(shared).toMatchObject({ reach, by: { agentType: HOST_ACTOR } });
  expect([live(), asked(), logged]).toEqual([1, [], []]);
});

test("a reviewed version that reaches no further is shared at its review; an unreviewed one is not", async () => {
  await made(1);
  await say("approve", 1);
  await made(2, { reviewed: false });
  expect([live(), asked()]).toEqual([1, []]);
  await made(3);
  expect(decided()).toEqual(["v1 yes", "v1 shared", "v3 shared"]);
  expect([live(), asked()]).toEqual([3, []]);
});

test("a version reaching a new site is asked about anew; until his yes, and after his no, the old one stays shared", async () => {
  await made(1, { reach: site("a.example") });
  await say("approve", 1);
  await made(2, { reach: site("a.example", "b.example") });
  expect([live(), asked()]).toEqual([1, ["t1 v2"]]);
  for (let i = 0; i < 2; i++) expect(await say("refuse", 2)).toEqual(ok);
  expect(decided()).toEqual(["v1 yes", "v1 shared", "v2 no"]);
  expect([live(), asked()]).toEqual([1, []]);
});

test("after his no only a version that reaches less is asked about; he can still say yes to the others", async () => {
  await made(1, { reach: site("a.example") });
  await say("refuse", 1);
  await made(2, { reach: site("a.example") });
  expect(asked()).toEqual([]);
  await made(3);
  expect(asked()).toEqual(["t1 v3"]);
  await say("refuse", 3);
  expect([live(), asked()]).toEqual([null, []]);
  expect(await say("approve", 3)).toEqual(ok);
  expect(live()).toBe(3);
});

test("stop sharing leaves nothing shared, also not an older version, until he says yes again", async () => {
  await made(1);
  await say("approve", 1);
  await made(2);
  expect(live()).toBe(2);
  for (let i = 0; i < 2; i++) expect(await send({ action: "withdraw" })).toEqual(ok);
  expect(decided().slice(-2)).toEqual(["v1 no", "v2 no"]);
  newHost(); // a restart shares nothing again either
  expect([live(), asked(), decided().length]).toEqual([null, [], 5]);
  await say("approve", 2);
  expect(live()).toBe(2);
});

test("taking back one yes leaves the version shared before it shared", async () => {
  const answered = () => {
    const ask = shareAsk(history(), true);
    return ask && [ask.version, ask.answered];
  };
  await made(1, { reach: site("a.example") });
  await say("approve", 1);
  await made(2, { reach: site("a.example", "b.example") });
  await say("approve", 2);
  expect([live(), answered()]).toEqual([2, null]);
  for (let i = 0; i < 2; i++) expect(await say("refuse", 2)).toEqual(ok);
  expect(decided()).toEqual(["v1 yes", "v1 shared", "v2 yes", "v2 shared", "v2 no"]);
  expect([live(), answered(), asked()]).toEqual([1, [2, true], []]);
});

test("taking back the only yes leaves nothing shared, and it still runs at home", async () => {
  await made(1);
  await say("approve", 1);
  expect(await say("refuse", 1, { sha256: "f".repeat(64) })).toEqual(no("not what is stored"));
  expect(live()).toBe(1);
  expect(await say("refuse", 1)).toEqual(ok);
  expect([live(), shareAsk(history(), true)]).toMatchObject([null, { version: 1, answered: true }]);
  permit(["run", "t1", "--"], cwd);
  expect(await host.handlers["tools.run"]({ argv: ["run", "t1", "--"], cwd }, open)).toMatchObject({ exitCode: 0 });
});

test("a yes to a version that an earlier yes already covers is fine and writes nothing", async () => {
  await made(1);
  await say("approve", 1);
  await made(2);
  await made(3);
  const before = history().length;
  for (const version of [1, 2, 3]) expect(await say("approve", version)).toEqual(ok);
  expect([history().length, live()]).toEqual([before, 3]);
  expect(await say("refuse", 3)).toEqual(no("does not wait")); // it has no yes of its own to take back
});

/** Where the host lets a version run, and what a new worker is offered there: at home, then in another project. */
async function places(version: number) {
  const out: string[] = [];
  for (const at of [cwd, projectDir(ctx.home, "other")]) {
    const argv = ["run", "t1", "--version", String(version), "--"];
    const { sha256, manifest } = loadVersion("t1", version);
    permit(argv, at, { version, sha256, reach: manifest.reach });
    const reply = await host.handlers["tools.run"]({ argv, cwd: at }, open);
    if ("refused" in reply) expect(reply.refused).toContain("made in another project");
    out.push(`${"refused" in reply ? "refused" : "runs"}, offered ${toolOffer(at, "coder").match(/t1 v\d+/g)?.join(" ") ?? "none"}`);
  }
  return out;
}

test("only what he said yes to runs and is offered in another project, and stopping takes effect at once", async () => {
  await made(1, { reviewed: false });
  expect(await places(1)).toEqual(["runs, offered none", "refused, offered none"]);
  await made(2);
  expect(await places(2)).toEqual(["runs, offered t1 v2", "refused, offered none"]);
  await say("approve", 2);
  expect(await places(2)).toEqual(["runs, offered t1 v2", "runs, offered t1 v2"]);
  expect(await places(1)).toEqual(["runs, offered t1 v2", "refused, offered t1 v2"]);
  await made(3, { reviewed: false });
  expect(await places(3)).toEqual(["runs, offered t1 v2", "refused, offered t1 v2"]);
  await made(4, { reach: site("b.example") }); // reviewed, but reaching further: its own project gets it, the others keep v2
  expect(await places(4)).toEqual(["runs, offered t1 v4", "refused, offered t1 v2"]);
  expect(await places(2)).toEqual(["runs, offered t1 v4", "runs, offered t1 v2"]);
  await say("refuse", 4);
  expect(await places(4)).toEqual(["runs, offered t1 v4", "refused, offered t1 v2"]);
  await made(5);
  expect(await places(5)).toEqual(["runs, offered t1 v5", "runs, offered t1 v5"]);
  await send({ action: "withdraw" });
  for (const version of [2, 5]) expect(await places(version)).toEqual(["runs, offered t1 v5", "refused, offered none"]);
});

test("stopping what is not shared changes nothing", async () => {
  await made(1);
  expect(await send({ action: "withdraw" })).toEqual(ok);
  expect([decided(), asked()]).toEqual([[], ["t1 v1"]]);
});

test("an answer about anything but the version he was asked about is refused and writes nothing", async () => {
  await made(1);
  await made(2, { reviewed: false });
  const before = history().length;
  for (const action of ["approve", "refuse"] as const) {
    for (const over of [{ sha256: "f".repeat(64) }, { sha256: undefined }, { version: 9 }, { version: "1" }, { version: undefined }]) expect(await say(action, 1, over)).toEqual(no("not what is stored"));
    expect(await say(action, 2)).toEqual(no("does not wait for your answer"));
  }
  for (const action of ["approve", "refuse", "withdraw"]) {
    for (const bad of [undefined, "", "wrong"]) await expect(send({ action, version: 1, sha256: loadVersion("t1", 1).sha256, key: bad })).rejects.toMatchObject({ exitCode: 403 });
  }
  expect(history()).toHaveLength(before);
  await made(3);
  expect(await say("approve", 1)).toEqual(no("does not wait")); // a newer one is asked about now
  expect(decided()).toEqual([]);
});

test("an archived tool and one changed outside the app take no answer", async () => {
  await made(1);
  await send({ action: "archive" });
  expect(asked()).toEqual([]);
  for (const action of ["approve", "refuse"] as const) expect(await say(action, 1)).toEqual(no("archived"));
  expect(await send({ action: "withdraw" })).toEqual(no("archived"));
  await send({ action: "restore" });
  expect(asked()).toEqual(["t1 v1"]);
  const { sha256 } = loadVersion("t1", 1);
  const files = join(ctx.app, "toolbox", "t1", "versions", "1", "main.ts");
  appendFileSync(files, "// more\n");
  expect(await send({ action: "approve", version: 1, sha256 })).toEqual(no());
  expect(asked()).toEqual([]);
  expect(logged.at(-1)).toContain("tool t1 is not asked about");
  appendFileSync(join(ctx.app, "toolbox", "t1", "history.jsonl"), "\n");
  for (const action of ["approve", "refuse", "withdraw"]) expect(await send({ action, version: 1, sha256 })).toEqual(no("changed without the app"));
  expect(decided()).toEqual([]);
});

test("a tool that needs a secret is never asked about nor shared", async () => {
  await made(1, { reach: reachOf({ secrets: ["MAIL_KEY"] }) });
  expect(asked()).toEqual([]);
  expect(await say("approve", 1)).toEqual(no("does not wait"));
  record("approved", 1); // even with a yes in its history
  newHost();
  expect(decided()).toEqual(["v1 yes"]);
});

test("a yes the host did not get to act on is acted on at its start, once, whatever another tool is like", async () => {
  await made(1, { id: "a-damaged" });
  record("approved", 1, "a-damaged");
  appendFileSync(join(ctx.app, "toolbox", "a-damaged", "history.jsonl"), "{cut\n");
  await made(1);
  record("approved", 1);
  for (let i = 0; i < 2; i++) newHost();
  expect(decided()).toEqual(["v1 yes", "v1 shared"]);
  expect(decided("a-damaged")).toEqual(["v1 yes"]);
  expect(live()).toBe(1);
});
