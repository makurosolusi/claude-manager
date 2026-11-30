import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { installCommand } from "../src/commands/install.command.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const repo = () => join(ctx.home, "repo");
const snapshot = () => parseSnapshot(readFileSync(policySnapshotPath(), "utf8"));
const inRepo = async (fn: () => unknown) => {
  const cwd = process.cwd();
  mkdirSync(join(repo(), ".git"), { recursive: true });
  process.chdir(repo());
  try {
    await fn();
  } finally {
    process.chdir(cwd);
  }
};
const quiet = async (fn: () => unknown) => {
  const log = console.log;
  console.log = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
  }
};

describe("install and uninstall keep the policy snapshot in step", () => {
  test("policy enabled: a project install recompiles the snapshot and coder keeps its own row", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => setProtect(c, "ask"));
    await inRepo(() => quiet(() => installCommand.run(["--scope", "project"])));
    expect(snapshot().matrix.coder).toBeDefined();
    const input = { agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "ls" }, cwd: realpathSync(repo()) };
    expect(decide(input, snapshot(), nodePolicyFs, { HOME: ctx.home }).row).toBe("coder");
  });

  test("a first install in project scope turns the policy on there, off by default", async () => {
    await inRepo(() => quiet(() => installCommand.run(["--scope", "project"])));
    expect(snapshot().protect).toBe("off");
    expect((await loadConfig()).policy).toMatchObject({ scope: "project", projectDir: realpathSync(repo()) });
  });

  test("full uninstall of the policy's scope leaves no snapshot", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => setProtect(c, "ask"));
    expect(existsSync(policySnapshotPath())).toBe(true);
    await quiet(() => runUninstall(["--scope", "user"], { env: {} }));
    expect(existsSync(policySnapshotPath())).toBe(false);
  });
});
