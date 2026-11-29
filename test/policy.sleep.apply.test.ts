import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, configPath, loadConfig } from "../src/config/config.store.ts";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, sleepOff, sleepOn } from "../src/policy/policy.apply.ts";
import { nodePolicyFs } from "../src/policy/policy.eval.paths.ts";
import { readOverlays } from "../src/policy/policy.overlays.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { SECRET_DENY_RULES } from "../src/policy/policy.presets.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { SLEEP_KEEP } from "../src/policy/policy.sleep.constants.ts";
import { listSleeps, sleepDir } from "../src/policy/sleep.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NO_MANAGED = { managed: [] as string[] }; // test-only: never read the machine's managed settings
const HOUR = 3_600_000;
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const perms = () => (json(join(ctx.claude, "settings.json")).permissions ?? {}) as { ask?: string[]; deny?: string[]; denyInsteadOfPrompting?: boolean };
const balanced = (c: Config) => applyPreset(c, "balanced", "user");
const night = () => readOverlays(nodePolicyFs).filter((o) => o.by === "sleep").map((o) => `${o.row}.${o.cap}`).sort();

function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}

async function enforced(build: (c: Config) => Config = balanced): Promise<void> {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy(build);
}

describe("compile and apply (v2)", () => {
  test("the snapshot is v2, stamped, and the settings carry no push ask rules", async () => {
    await enforced();
    const snap = json(policySnapshotPath());
    expect(snap).toMatchObject({ version: 2, compiledBy: expect.any(String), configSha: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(snap.delegate.caps).not.toContain("push");
    expect((perms().ask ?? []).filter((r) => /push|publish|release|deploy/.test(r))).toEqual([]);
  });

  test("no permissions.ask is written; a re-apply removes the rm -r ask rules an earlier version recorded", async () => {
    await enforced();
    expect(perms().ask ?? []).toEqual([]);
    // What a pre-delete-cell apply left behind: the rules in settings, owned by the policy record.
    const old = ["Bash(rm -rf *)", "Bash(rm -r *)"];
    const path = join(ctx.claude, "settings.json");
    const settings = json(path);
    settings.permissions.ask = [...old, "Bash(docker push *)"];
    writeFileSync(path, JSON.stringify(settings));
    const m = await loadManifest();
    m.policy!.entries.push(...old.map((value) => ({ list: "permissions.ask" as const, value })));
    await saveManifest(m);
    await applyPolicy((c) => c);
    expect(perms().ask).toEqual(["Bash(docker push *)"]);
    expect((await loadManifest()).policy!.entries.filter((e) => e.list === "permissions.ask")).toEqual([]);
  });

  test("the secret deny rules are written only while no row allows secrets", async () => {
    await enforced();
    expect(perms().deny).toEqual(expect.arrayContaining([...SECRET_DENY_RULES]));
    await applyPolicy((c) => setCell(c, "coder", "secrets", "allow"));
    expect((perms().deny ?? []).filter((r) => SECRET_DENY_RULES.includes(r))).toEqual([]);
  });

  test("the first v2 apply migrates temporary cells to overlays and removes the v1 files", async () => {
    await enforced();
    const lifted = join(ctx.app, "orders", ".lifted.json");
    mkdirSync(join(ctx.app, "orders"), { recursive: true });
    mkdirSync(join(ctx.app, "host", "grants"), { recursive: true });
    writeFileSync(lifted, "{}");
    const cfg = json(configPath());
    cfg.policy.escalate = true;
    cfg.policy.temporary = [{ row: "coder", cap: "web", decision: "allow", from: "ask", until: new Date(Date.now() + HOUR).toISOString() }];
    cfg.policy.protectRecursiveDelete = false;
    writeFileSync(configPath(), JSON.stringify(cfg));
    const { config } = await applyPolicy((c) => c);
    expect(config.policy).not.toHaveProperty("temporary");
    expect(config.policy).not.toHaveProperty("protectRecursiveDelete");
    expect(config.policy!.overrides.coder).toEqual({ delete: "allow" });
    expect(readOverlays(nodePolicyFs)).toMatchObject([{ row: "coder", cap: "web", by: "owner" }]);
    expect(existsSync(lifted) || existsSync(join(ctx.app, "host", "grants"))).toBe(false);
  });
});

describe("sleep", () => {
  test("sleep on adds the night overlays (never over an owner cell), sleep off removes them", async () => {
    await enforced((c) => setCell(balanced(c), "main", "edit", "deny"));
    await sleepOn({ projectDir: repo(), scope: "all" }, NO_MANAGED);
    expect(perms().denyInsteadOfPrompting).toBe(true);
    expect(json(policySnapshotPath()).sleep).not.toHaveProperty("mainRow");
    expect(night()).not.toContain("main.edit");
    expect(night().length).toBeGreaterThan(0);
    await sleepOff(NO_MANAGED);
    expect(night()).toEqual([]);
    expect(perms().denyInsteadOfPrompting).toBeUndefined();
  });

  test("night overlays target the rows the sleeping sessions read; never edit on the manager row", async () => {
    await enforced();
    await sleepOn({ projectDir: repo(), scope: "managers" }, NO_MANAGED);
    expect(night().every((c) => c.startsWith("manager."))).toBe(true);
    expect(night()).toContain("manager.git");
    expect(night()).not.toContain("manager.edit");
    await sleepOff(NO_MANAGED);
    await sleepOn({ projectDir: repo(), scope: "all" }, NO_MANAGED);
    expect(night()).toEqual(expect.arrayContaining(["main.edit", "manager.git"]));
    expect(night()).not.toContain("manager.edit");
    await sleepOff(NO_MANAGED);
    await applyPolicy((c) => ({ ...c, policy: { ...c.policy!, mainUsesAgentRow: false } }));
    await sleepOn({ projectDir: repo(), scope: "managers" }, NO_MANAGED);
    expect(night().every((c) => c.startsWith("main."))).toBe(true);
    expect(night().length).toBeGreaterThan(0);
  });

  test("with scope all a project-scope policy sleeps at user scope and comes back on wake", async () => {
    const dir = repo();
    await install(resolveTarget("project", dir), await loadConfig());
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c) => applyPreset(c, "balanced", "project", { projectDir: dir }));
    const { config } = await sleepOn({ projectDir: dir, scope: "all" }, NO_MANAGED);
    expect(config.policy!.scope).toBe("user");
    expect(perms().denyInsteadOfPrompting).toBe(true);
    const awake = await sleepOff(NO_MANAGED);
    expect(awake.config.policy).toMatchObject({ scope: "project", projectDir: dir });
  });

  test("an expired sleep is never written back; uninstall clears a sleep", async () => {
    await enforced();
    await sleepOn({ projectDir: repo() }, { ...NO_MANAGED, now: new Date(Date.now() - 9 * HOUR) });
    const { config } = await applyPolicy(balanced);
    expect(perms().denyInsteadOfPrompting).toBeUndefined();
    expect(config.policy!.lastSleep!.how).toBe("auto");
    await sleepOn({ projectDir: repo() }, NO_MANAGED);
    await uninstall(resolveTarget("user"));
    expect((await loadConfig()).policy!.lastSleep!.how).toBe("off");
  });

  test("sleepOn keeps the SLEEP_KEEP newest sleep dirs", async () => {
    for (let d = 1; d <= 7; d++) sleepDir(`2026-11-0${d}T01:00:00Z`);
    await enforced();
    await sleepOn({ projectDir: repo() }, NO_MANAGED);
    expect(listSleeps()).toHaveLength(SLEEP_KEEP);
  });
});
