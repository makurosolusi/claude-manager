import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { cliTails, cliWords } from "../src/policy/policy.three.ts";
import { bestOfRounds, speedLimit, timed } from "./perf.limit.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The hook judges every command before it runs: a very long one must cost milliseconds, and hide nothing.
useTempHome();
const { ctx } = useProject();
const SIZE = 100_000;
const LIMIT_MS = 200;
const fill = (piece: string) => piece.repeat(Math.ceil(SIZE / piece.length));
const judge = (tool_name: string, tool_input: object) =>
  decide({ cwd: ctx.project, session_id: "s", agent_id: "a1", agent_type: "coder", tool_name, tool_input }, snapshotFor("ask"), nodePolicyFs, { HOME: process.env.HOME! });

describe("a 100 KB line is judged fast", () => {
  test.each([
    ["repeated test runs", fill("bun test test/a.test.ts ")], ["one long path", fill("test/")], ["quotes", fill(`"`)], ["a long path to bun test", `bun test ${fill("test/")}`],
  ])("%s", async (label, command) => {
    const limit = speedLimit(LIMIT_MS);
    const best = await bestOfRounds(limit, () => timed(() => judge("Bash", { command })));
    console.log(`${label}: ${best.toFixed(1)}ms`);
    expect(best).toBeLessThanOrEqual(limit);
  });
});

test("cliTails finds what cliWords finds in each tail", () => {
  const WORDS = ["bun", "node", "run", "claude-manager", "src/cli.ts", "x"];
  const N = WORDS.length;
  for (let n = 0; n < N ** 5; n++) {
    const argv = Array.from({ length: 5 }, (_, k) => WORDS[Math.floor(n / N ** k) % N]!);
    const each = argv.map((_, i) => cliWords(argv.slice(i))?.length).filter((l) => l !== undefined);
    const got = cliTails(argv).map((t) => t.length);
    if (String([...new Set(each)].sort()) !== String([...got].sort())) expect([argv, got]).toEqual([argv, each]);
  }
});

describe("a long path that is a real one after normalising still counts", () => {
  const up = fill("a/../");
  test("the state folder's file, by Read and by the shell", () => {
    const file = `${appDir()}/${up}claude-connection.json`;
    expect(judge("Read", { file_path: file }).rule).toBe("owner:connection");
    expect(judge("Bash", { command: `cat ${file}` }).rule).toBe("owner:connection");
  });

  test("a link to the state folder", () => {
    mkdirSync(appDir(), { recursive: true });
    const link = join(ctx.project, "link");
    symlinkSync(appDir(), link);
    for (const path of [`${ctx.project}/${up}link`, `${up}link`, `${ctx.project}/${up}link/claude-connection.x/..`]) {
      expect([path.slice(-40), judge("Read", { file_path: path }).rule]).toEqual([path.slice(-40), "owner:connection"]);
    }
  });

  test("a name under the link that is itself too long to exist", () => {
    mkdirSync(appDir(), { recursive: true });
    symlinkSync(appDir(), join(ctx.project, "link"));
    expect(judge("Read", { file_path: `${ctx.project}/link/claude-connection.json/${fill("b/")}` }).rule).toBe("owner:connection");
  });
});
