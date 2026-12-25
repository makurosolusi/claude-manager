import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";
import { historyProblem, historyStatePath, settleHistory } from "../src/toolbox/toolbox.history.state.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, manifestOf, permit, projectDir, recordEvent } from "./toolbox.fixture.ts";

// A host that dies, or cannot write, at any point of recording a tool's history leaves a tool that still works.

const ctx = useTempHome();
let cwd = "";
beforeEach(() => void (cwd = projectDir(ctx.home)));

const historyFile = (id = "t1") => join(ctx.app, "toolbox", id, "history.jsonl");
const stateNow = () => JSON.parse(fs.readFileSync(historyStatePath(), "utf8"))[
  "t1"
];

/** Runs `fn` with the disk failing (as a crash would stop it) from the `nth` time `name` is called on. */
function dying(name: "renameSync" | "appendFileSync", nth: number, fn: () => unknown): void {
  const real = fs[name] as (...a: unknown[]) => unknown;
  let calls = 0;
  const spies = [spyOn(console, "error").mockImplementation(() => {}), spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
    if (++calls >= nth) throw Object.assign(new Error("ENOSPC: disk full"), { code: "ENOSPC" });
    return real(...a);
  }) as never)];
  try {
    fn();
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

function proposeAgain(id = "t1") {
  const argv = ["propose", "/tmp/x", "--why", "seen twice"];
  permit(argv, cwd, { agentId: "a1", agentType: "toolsmith" });
  const tool = { manifest: manifestOf(id) as never, files: { "main.ts": "console.log(2);\n" }, cases: [{ args: [], exit: 0, stdout: ["2"] }] };
  return toolboxHost({ log: () => {} }).handlers["tools.propose"]({ argv, cwd, ...tool }, { onClose: () => {} });
}

describe("an interrupted write", () => {
  test("after the history, before its hash is settled: the tool is trusted and can be proposed again", async () => {
    makeTool("t1", { cwd });
    // The announcement is the first rename, settling it the second.
    dying("renameSync", 2, () => recordEvent("t1", "tested", cwd));
    expect(fs.readFileSync(historyFile(), "utf8")).toContain('"tested"');
    expect(historyProblem("t1")).toBeNull();
    expect(await proposeAgain()).toMatchObject({ version: 2 });
    expect(stateNow()).toBeString();
  });

  test("before the history was written: the tool is as it was", async () => {
    makeTool("t1", { cwd });
    dying("appendFileSync", 1, () => expect(() => recordEvent("t1", "tested", cwd)).toThrow("could not record"));
    expect(historyProblem("t1")).toBeNull();
    expect(await proposeAgain()).toMatchObject({ version: 2 });
  });

  test("a version placed but not recorded does not hide the one before it, nor block a first version", async () => {
    makeTool("t1", { cwd });
    for (const id of ["t1", "t2"]) dying("appendFileSync", 1, () => expect(() => makeTool(id, { cwd })).toThrow("could not record"));
    expect(fs.readdirSync(join(ctx.app, "toolbox", "t1", "versions")).filter((n) => !n.startsWith("."))).toEqual(["1"]);
    expect(await proposeAgain("t1")).toMatchObject({ version: 2 });
    expect(await proposeAgain("t2")).toMatchObject({ version: 1 });
  });

  test("half a line of the host's own is cut off", () => {
    makeTool("t1", { cwd });
    const whole = fs.readFileSync(historyFile(), "utf8");
    dying("appendFileSync", 1, () => expect(() => recordEvent("t1", "tested", cwd)).toThrow());
    pend(whole);
    fs.appendFileSync(historyFile(), '{"at":"20');
    settleHistory("t1");
    expect(fs.readFileSync(historyFile(), "utf8")).toBe(whole);
    expect(historyProblem("t1")).toBeNull();
  });
});

/** The state a crash leaves between the announcement and the write. */
function pend(whole: string): void {
  const was = new Bun.CryptoHasher("sha256").update(whole).digest("hex");
  fs.writeFileSync(historyStatePath(), JSON.stringify({ t1: { was, next: "f".repeat(64) } }));
}

describe("a real change from outside is refused", () => {
  test("after a settled write, also when it only goes back to what was there before", () => {
    makeTool("t1", { cwd });
    const before = fs.readFileSync(historyFile(), "utf8");
    recordEvent("t1", "archived", cwd);
    fs.writeFileSync(historyFile(), before);
    settleHistory("t1");
    expect(historyProblem("t1")).toContain("changed without the app");
    expect(() => recordEvent("t1", "tested", cwd)).toThrow("changed without the app");
  });

  test("while a write is still open", async () => {
    makeTool("t1", { cwd });
    const whole = fs.readFileSync(historyFile(), "utf8");
    pend(whole);
    fs.writeFileSync(historyFile(), `${whole}${whole}`);
    settleHistory("t1");
    expect(historyProblem("t1")).toContain("changed without the app");
    expect(await proposeAgain()).toMatchObject({ refused: expect.stringContaining("changed without the app") });
    expect(fs.readFileSync(historyFile(), "utf8")).toBe(`${whole}${whole}`);
  });
});
