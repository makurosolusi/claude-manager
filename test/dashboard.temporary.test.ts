import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { finalizeTemporaryTick } from "../src/commands/dashboard.policy.tick.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy, previewPolicy } from "../src/policy/policy.apply.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { applyPreset, cellValue, setTemporary } from "../src/policy/policy.service.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const HOUR = 3_600_000;
const UNTIL = new Date(Date.now() + HOUR).toISOString();
const LATER = new Date(Date.now() + 2 * HOUR);
let cwd: string;

const snapshot = () => JSON.parse(readFileSync(policySnapshotPath(), "utf8")) as PolicySnapshot;
const quiet = async <T>(fn: () => Promise<T>): Promise<T> => {
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = log;
  }
};

beforeEach(async () => {
  cwd = process.cwd();
  mkdirSync(join(ctx.home, "repo", ".git"), { recursive: true });
  process.chdir(realpathSync(join(ctx.home, "repo")));
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => applyPreset(c, "balanced", "user"));
  await applyPolicy((c) => setTemporary(c, "coder", "shell", "allow", UNTIL, new Date()));
});
afterEach(() => process.chdir(cwd));

describe("temporary cells expire through applyPolicy", () => {
  test("before until the cell stays allow; an apply after until writes the reverted cell to config and snapshot", async () => {
    expect(cellValue(await loadConfig(), "coder", "shell")).toBe("allow");
    expect(snapshot().matrix.coder!.shell).toBe("allow");
    const plan = await previewPolicy((await loadConfig()), { });
    expect(plan.snapshot!.matrix.coder!.shell).toBe("allow");

    await applyPolicy((c) => c, { now: LATER });
    const config = await loadConfig();
    expect(cellValue(config, "coder", "shell")).toBe("ask");
    expect(config.policy!.temporary).toBeUndefined();
    expect(snapshot().matrix.coder!.shell).toBe("ask");
    expect(snapshot().temporary).toBeUndefined();
  });
});

describe("finalizeTemporaryTick", () => {
  test("reverts an expired entry; before until it is a no-op", async () => {
    expect(await finalizeTemporaryTick(false, new Date(Date.now()))).toBeNull();
    expect(cellValue(await loadConfig(), "coder", "shell")).toBe("allow");
    expect(await quiet(() => finalizeTemporaryTick(false, LATER))).toBeNull();
    const config = await loadConfig();
    expect(cellValue(config, "coder", "shell")).toBe("ask");
    expect(config.policy!.temporary).toBeUndefined();
    expect(snapshot().matrix.coder!.shell).toBe("ask");
  });

  test("skipped read-only and without the dev opt-in; a failure is a warning, not a throw", async () => {
    const before = readFileSync(configPath(), "utf8");
    expect(await finalizeTemporaryTick(true, LATER)).toBeNull();
    expect(readFileSync(configPath(), "utf8")).toBe(before);
    const dev = process.env.CLAUDE_MANAGER_DEV_POLICY;
    delete process.env.CLAUDE_MANAGER_DEV_POLICY; // source run, no opt-in: canApplyHook() is false
    expect(await finalizeTemporaryTick(false, LATER)).toBeNull();
    expect(readFileSync(configPath(), "utf8")).toBe(before);
    process.env.CLAUDE_MANAGER_DEV_POLICY = dev ?? "1";
    const settings = join(ctx.claude, "settings.json");
    expect(existsSync(settings)).toBe(true);
    writeFileSync(settings, "{ not json");
    expect(await finalizeTemporaryTick(false, LATER)).toStartWith("revert temporary policy: ");
    expect(cellValue(await loadConfig(), "coder", "shell")).toBe("allow");
  });
});
