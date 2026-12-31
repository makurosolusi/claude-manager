import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfig, saveConfig } from "../src/config/config.store.ts";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, ensurePolicy } from "../src/policy/policy.apply.ts";
import { parseSnapshot } from "../src/policy/policy.eval.ts";
import { hookGroup, messageLockHook } from "../src/policy/policy.hook.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { assertAwake, migratePolicy } from "../src/policy/policy.service.ts";
import { baseConfig } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NOW = new Date();
const at = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();
// test-only: what 2.0 to 2.3 stored, every flag set.
const old = (extra: object = {}) => ({
  ...baseConfig(),
  policy: {
    enabled: true, preset: "balanced", scope: "user", overrides: { coder: { push: "allow", web: "deny" }, main: { delete: "default" } }, defaultMode: "acceptEdits",
    testCommands: ["make check"], workersAskManager: false, mainUsesAgentRow: false, handbackGuard: false, protectRecursiveDelete: false, escalate: true, temporary: [],
    extraPaths: { steward: ["~/.claude/CLAUDE.md"] }, delegation: { enabled: true, caps: ["shell"], maxTtlMin: 60, managers: {} }, ...extra,
  },
}) as unknown as Config;
const sleep = { since: at(-60), until: at(300), projectDir: "/p", maxContinues: 5, scope: "all", restore: { scope: { projectDir: "/p" } } };

describe("migration from 2.x", () => {
  test("lands on off, keeps the owner's cells, drops presets, flags and outside paths; idempotent", () => {
    const { config, notice } = migratePolicy(old(), NOW);
    expect(config.policy).toEqual({
      enabled: true, protect: "off", scope: "user", overrides: { coder: { push: "allow", web: "deny" }, main: { delete: "default" } },
      testCommands: ["make check"], delegation: { caps: ["shell"], maxTtlMin: 60 }, presets: { custom: [] },
    });
    expect(notice).toContain("3 cell(s) you set by hand were kept");
    expect(notice).toContain("set-paths");
    expect(migratePolicy(config, NOW)).toEqual({ config });
    expect(migratePolicy(baseConfig(), NOW)).toEqual({ config: baseConfig() });
  });

  test("a sleep in progress is ended, its project scope put back, and it never blocks the update", () => {
    const config = old({ sleep });
    expect(() => assertAwake(config)).not.toThrow();
    const next = migratePolicy(config, NOW);
    expect(next.config.policy).toMatchObject({ protect: "off", scope: "project", projectDir: "/p", lastSleep: { how: "off" } });
    expect(next.config.policy!.sleep).toBeUndefined();
    expect(next.notice).toContain("Sleep mode was ended");
  });

  test("the 2.x settings footprint goes: deny rules, denyInsteadOfPrompting; the saved defaultMode stays, after uninstall too", async () => {
    const path = join(ctx.claude, "settings.json");
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{\n   "theme": "dark",  "permissions": { "deny": ["Bash(x)"] }\n}';
    writeFileSync(path, original);
    await install(resolveTarget("user"), await loadConfig());
    // test-only: what 2.x wrote and recorded.
    const before = JSON.parse(readFileSync(path, "utf8"));
    const stale = { matcher: "^(Bash)$", hooks: [{ type: "command", command: "/usr/bin/env", args: ["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", "/x/claude-manager", "hook", "pre-tool-use"], timeout: 5 }] };
    const handback = { hooks: [{ type: "command", command: "/x/claude-manager", args: ["hook", "handback"], timeout: 5 }] };
    const s = structuredClone(before);
    s.permissions.deny.push("Read(**/.env)");
    s.permissions.defaultMode = "acceptEdits";
    s.permissions.denyInsteadOfPrompting = true;
    s.hooks.PreToolUse = [stale];
    s.hooks.Stop.push(handback);
    writeFileSync(path, JSON.stringify(s, null, 2) + "\n");
    const manifest = await loadManifest();
    manifest.installs[path]!.hooks!.push({ event: "Stop", group: handback });
    manifest.policy = {
      settingsPath: path, entries: [{ list: "permissions.deny", value: "Read(**/.env)" }], hook: { group: stale }, compiledPath: policySnapshotPath(), appliedAt: at(0),
      keys: { "permissions.defaultMode": { written: "acceptEdits" }, "permissions.denyInsteadOfPrompting": { written: true } },
    };
    await saveManifest(manifest);
    await saveConfig(old({ sleep: { ...sleep, restore: undefined } }));

    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    await install(resolveTarget("user"), await loadConfig());
    expect(await ensurePolicy()).toStartWith("Protection is off");
    expect(err.mock.calls.filter(([l]) => String(l).includes("The old strict/balanced/autonomous presets are gone; "))).toHaveLength(1);
    const now = JSON.parse(readFileSync(path, "utf8"));
    expect(now.permissions).toEqual({ deny: ["Bash(x)"], defaultMode: "acceptEdits" }); // the owner's saved choice keeps its meaning
    expect((await loadManifest()).policy!.keys).toEqual({});
    // The policy group and the match-all message-lock group, each once; the 2.x group is gone.
    expect(now.hooks.PreToolUse).toEqual([hookGroup(), messageLockHook().group]);
    expect(now.hooks.PreToolUse).not.toContainEqual(stale);
    expect(JSON.stringify(now)).not.toContain("handback");
    expect(parseSnapshot(readFileSync(policySnapshotPath(), "utf8"))).toMatchObject({ protect: "off", matrix: { coder: { push: "allow", web: "deny" }, reviewer: {} } });
    const text = readFileSync(path, "utf8");
    err.mockClear();
    await ensurePolicy();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
    expect(readFileSync(path, "utf8")).toBe(text);

    await uninstall(resolveTarget("user"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ theme: "dark", permissions: { deny: ["Bash(x)"], defaultMode: "acceptEdits" } });
    expect(existsSync(policySnapshotPath())).toBe(false);
  });

  test.each(["strict", "balanced"])("a 2.x owner who picked %s keeps the mode: no update moves it to skip permissions", async (preset) => {
    await install(resolveTarget("user"), await loadConfig());
    await saveConfig(old({ preset, overrides: {}, defaultMode: undefined }));
    const facts = { uid: () => 501, version: async () => "2.1.400", managed: () => [] };
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    for (let i = 0; i < 2; i++) expect(await ensurePolicy(facts)).not.toContain("Agents work without asking");
    err.mockRestore();
    expect(JSON.parse(readFileSync(join(ctx.claude, "settings.json"), "utf8")).permissions?.defaultMode).toBeUndefined();
    expect((await loadConfig()).policy!.presets).toEqual({ custom: [] });
  });

  test("uninstalling over a 2.x policy that is asleep migrates it and ends the sleep", async () => {
    await install(resolveTarget("user"), await loadConfig());
    const manifest = await loadManifest();
    manifest.policy = { settingsPath: join(ctx.claude, "settings.json"), entries: [], hook: null, compiledPath: policySnapshotPath(), appliedAt: at(0), keys: {} };
    await saveManifest(manifest);
    await saveConfig(old({ sleep: { ...sleep, restore: undefined } }));
    await uninstall(resolveTarget("user"));
    expect((await loadConfig()).policy).toMatchObject({ protect: "off", lastSleep: { how: "off" }, overrides: { coder: { web: "deny" } } });
  });

  test("a policy that was turned off stays off, and nothing is written to settings", async () => {
    await install(resolveTarget("user"), await loadConfig());
    const before = readFileSync(join(ctx.claude, "settings.json"), "utf8");
    await saveConfig(old({ enabled: false }));
    const err = spyOn(process.stderr, "write").mockImplementation(() => true);
    await applyPolicy((c) => c);
    err.mockRestore();
    expect((await loadConfig()).policy).toMatchObject({ enabled: false, protect: "off", overrides: { coder: { web: "deny" } } });
    expect(readFileSync(join(ctx.claude, "settings.json"), "utf8")).toBe(before);
  });
});
