import { beforeEach, expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { hostCall } from "../src/host/host.client.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { HOST_VERBS } from "../src/host/host.types.ts";
import { writeDashboardKey } from "../src/telegram/telegram.dashkey.ts";
import { readHistory } from "../src/toolbox/store.history.ts";
import { loadVersion } from "../src/toolbox/store.read.ts";
import { historyProblem } from "../src/toolbox/toolbox.history.state.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import type { ToolRunResult } from "../src/toolbox/toolbox.types.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, recordEvent } from "./toolbox.fixture.ts";

const ctx = useTempHome();
const open = { onClose: () => {} };
let cwd = "";
const key = "key-for-tests"; // test-only
let hold: Promise<void> | undefined;
let started = 0;
let host: ReturnType<typeof toolboxHost>;

beforeEach(() => {
  cwd = projectDir(ctx.home);
  hold = undefined;
  started = 0;
  host = toolboxHost({ log: () => {}, dashboardKey: key, run: async (): Promise<ToolRunResult> => {
    started++;
    await hold;
    return { kind: "ran", exitCode: 0, stdout: "hi", stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] };
  } });
  makeTool("t1", { cwd });
});

type Args = Parameters<(typeof host)["handlers"]["tools.owner"]>[0];
const owner = (action: Args["action"], over: Partial<Args> = {}) => host.handlers["tools.owner"]({ action, id: "t1", by: "Ana", key, ...over } as Args, open);
const events = () => readHistory("t1").events.map((e) => e.event);
const run = () => {
  permit(["run", "t1", "--"], cwd);
  return host.handlers["tools.run"]({ argv: ["run", "t1", "--"], cwd }, open);
};

test("without this boot's dashboard key nothing happens, also over the socket", async () => {
  expect(HOST_VERBS).toContain("tools.owner");
  const inFile = writeDashboardKey(); // not the one this host holds
  for (const bad of [undefined, "", "wrong", inFile, 7 as never]) {
    for (const action of ["archive", "restore"] as const) {
      await expect(owner(action, { key: bad })).rejects.toMatchObject({ exitCode: 403, code: "dashboard-only", message: "only the owner decides that, on the Tools page" });
    }
  }
  const server = serveHost({ handlers: host.handlers, log: () => {} });
  try {
    await server.ready;
    await expect(hostCall({ verb: "tools.owner", args: { action: "archive", id: "t1", by: "x" } })).rejects.toMatchObject({ status: 403 });
    expect(events()).toEqual(["created"]);
    expect(await hostCall({ verb: "tools.owner", args: { action: "archive", id: "t1", by: "x", key } })).toEqual({ ok: true });
  } finally {
    await server.stop();
  }
  expect(events()).toEqual(["created", "archived"]);
});

test("a host without a key lets nobody pass, whatever the file says", async () => {
  host = toolboxHost({ log: () => {} });
  for (const bad of [undefined, "", key, writeDashboardKey()]) await expect(owner("archive", { key: bad })).rejects.toThrow("only the owner");
});

test("archive and restore, each once however often it is asked, by the owner", async () => {
  expect(await owner("restore")).toEqual({ ok: true });
  expect(events()).toEqual(["created"]);
  for (let i = 0; i < 2; i++) expect(await owner("archive")).toEqual({ ok: true });
  expect(events()).toEqual(["created", "archived"]);
  expect(await run()).toEqual({ refused: "tool t1 is archived." });
  for (let i = 0; i < 2; i++) expect(await owner("restore")).toEqual({ ok: true });
  expect(events()).toEqual(["created", "archived", "restored"]);
  expect(await run()).toMatchObject({ exitCode: 0 });
  expect(readHistory("t1").events[1]!.by).toEqual({ agentType: "owner", managerId: "", device: expect.any(String), name: "Ana" });
  expect(historyProblem("t1")).toBeNull();
});

test("his name is one short clean line", async () => {
  await owner("archive", { by: `A\u001b[31mna\n‮<x>${"y".repeat(100)}` });
  const { name } = readHistory("t1").events.at(-1)!.by;
  expect(name).toMatch(/^Ana <x>y+…$/);
  expect(name).toHaveLength(40);
  await owner("restore", { by: 5 as never });
  expect(readHistory("t1").events.at(-1)!.by.name).toBeUndefined();
});

test("run, test, propose and review of an archived tool are refused", async () => {
  recordEvent("t1", "tested", cwd);
  await owner("archive");
  const why = { refused: "tool t1 is archived." };
  expect(await run()).toEqual(why);
  permit(["test", "t1"], cwd);
  expect(await host.handlers["tools.test"]({ argv: ["test", "t1"], cwd }, open)).toEqual(why);
  const propose = ["propose", "/tmp/x", "--why", "once more"];
  permit(propose, cwd, { agentId: "a1", agentType: "toolsmith" });
  expect(await host.handlers["tools.propose"]({ argv: propose, cwd, manifest: manifestOf("t1") as never, files: { "main.ts": "1;\n" }, cases: [{ args: [], exit: 0, stdout: [] }] }, open)).toEqual(why);
  const review = ["review", "t1", "--version", "1", "--sha", loadVersion("t1", 1).sha256, "--ok", "--why", "read it"];
  permit(review, cwd, { agentId: "rev", agentType: "reviewer" });
  expect(await host.handlers["tools.review"]({ argv: review, cwd }, open)).toEqual(why);
  expect(started).toBe(0);
});

test("a run in progress ends normally", async () => {
  const gate = Promise.withResolvers<void>();
  hold = gate.promise;
  const going = run();
  while (!started) await Bun.sleep(5);
  await owner("archive");
  gate.resolve();
  expect(await going).toMatchObject({ exitCode: 0 });
});

test("a history changed by hand, an unknown tool, bad words and a stopping host are refused", async () => {
  await owner("archive");
  for (const id of ["none", "../t1", 5 as never]) expect(await owner("restore", { id })).toEqual({ refused: expect.any(String) });
  expect(await owner("share" as never)).toEqual({ refused: expect.stringContaining("one of archive, restore, withdraw, approve, refuse, unanswer") });
  appendFileSync(join(ctx.app, "toolbox", "t1", "history.jsonl"), "\n");
  expect(await owner("restore")).toEqual({ refused: expect.stringContaining("changed without the app") });
  expect(events()).toEqual(["created", "archived"]);
  host.dispose();
  expect(await owner("restore")).toEqual({ refused: expect.stringContaining("stopping") });
});
