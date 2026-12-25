import { expect, test } from "bun:test";
import { readHistory } from "../src/toolbox/store.history.ts";
import { toolboxHost } from "../src/toolbox/toolbox.host.ts";
import type { ToolRunInput, ToolRunResult } from "../src/toolbox/toolbox.types.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, permit, projectDir } from "./toolbox.fixture.ts";

const ctx = useTempHome();

/** Stands in for the runner: prints its words, as the fixture's tool does. */
const echo = async (input: ToolRunInput): Promise<ToolRunResult> => (
  { kind: "ran", exitCode: 0, stdout: input.args.join(" "), stderr: "", truncated: false, timedOut: false, ms: 1, survivors: [] }
);

async function testTool(expected: string) {
  const cwd = projectDir(ctx.home);
  makeTool("t1", { cwd, cases: [{ args: ["hi"], exit: 0, stdout: ["hi"] }, { args: ["yo"], exit: 0, stdout: [expected] }] });
  const argv = ["test", "t1"];
  permit(argv, cwd);
  const host = toolboxHost({ log: () => {}, run: echo });
  const reply = await host.handlers["tools.test"]({ argv, cwd }, { onClose: () => {} });
  return { reply, tested: readHistory("t1").events.filter((e) => e.event === "tested") };
}

test("tools test with every case passing records a good result", async () => {
  const { reply, tested } = await testTool("yo");
  expect(reply).toMatchObject({ id: "t1", version: 1, ok: true, cases: [{ n: 1, ok: true }, { n: 2, ok: true }] });
  expect(tested).toMatchObject([{ version: 1, ok: true }]);
});

test("tools test with one failing case records a failed result", async () => {
  const { reply, tested } = await testTool("something else");
  expect(reply).toMatchObject({ ok: false, cases: [{ n: 1, ok: true }, { n: 2, ok: false, stdout: "yo" }] });
  expect(tested).toMatchObject([{ version: 1, ok: false }]);
});
