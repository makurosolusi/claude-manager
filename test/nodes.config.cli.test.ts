import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { CliError } from "../src/cli.error.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { configPath } from "../src/config/config.store.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

async function cli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const lines: string[] = [];
  try {
    const code = await runConfig(args, { out: (t) => void lines.push(t), env });
    return { code, text: lines.join("\n") };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode, text: err.message };
  }
}
const saved = () => (existsSync(configPath()) ? JSON.parse(readFileSync(configPath(), "utf8")) : {});

test("set, dry-run and reset write the nested nodes object, never a flat dotted key", async () => {
  expect((await cli(["set", "nodes.escalateAfterMin", "30", "--dry-run"])).code).toBe(0);
  expect(existsSync(configPath())).toBe(false);
  expect((await cli(["set", "nodes.escalateAfterMin", "30"])).code).toBe(0);
  expect((await cli(["set", "nodes.messagesPerHour", "12"])).code).toBe(0);
  expect(saved().nodes).toEqual({ escalateAfterMin: 30, messagesPerHour: 12 });
  expect(saved()).not.toHaveProperty(["nodes.escalateAfterMin"]);
  expect((await cli(["get", "nodes.escalateAfterMin"])).text).toContain("30");
  expect((await cli(["reset", "nodes.escalateAfterMin"])).code).toBe(0);
  expect(saved().nodes).toEqual({ messagesPerHour: 12 });
  expect((await cli(["set", "nodes.escalateAfterMin", "none"])).code).toBe(0);
});

test("out-of-range values are refused and nothing is written", async () => {
  for (const args of [["nodes.escalateAfterMin", "4"], ["nodes.messagesPerHour", "61"], ["nodes.messagesPerHour", "0"]]) {
    expect((await cli(["set", ...args])).code).not.toBe(0);
  }
  expect(existsSync(configPath())).toBe(false);
});

test("both keys are owner-only: an agent session is refused, also for dry-run and reset", async () => {
  for (const env of [{ CLAUDE_MANAGER_HOST_SESSION: "m1" }, { CLAUDECODE: "1" }]) {
    for (const key of ["nodes.escalateAfterMin", "nodes.messagesPerHour"]) {
      for (const args of [["set", key, "10"], ["set", key, "10", "--dry-run"], ["reset", key]]) {
        const r = await cli(args, env);
        expect([r.code, r.text.startsWith(`${key} is owner-only`)]).toEqual([1, true]);
      }
    }
  }
  expect(existsSync(configPath())).toBe(false);
});
