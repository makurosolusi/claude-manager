import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { loadManifest, saveManifest, skippedPresets } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { formatOps, resolveTarget } from "../src/install/install.target.ts";
import { effectivePolicy, matrixOf } from "../src/policy/policy.effective.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { writeOrder } from "../src/policy/policy.orders.ts";
import { PRESET_NAMES } from "../src/policy/policy.presets.ts";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import { resolveRoles } from "../src/roles/roles.registry.ts";
import { removeRole } from "../src/roles/roles.service.ts";
import { baseConfig, policyConfig, snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const agentsDir = () => join(ctx.claude, "agents");
const releaserFile = () => join(agentsDir(), "releaser.md");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only session id

const RELEASER_ROW = {
  read: "allow", edit: "deny", test: "allow", shell: "allow", web: "default", agents: "default", git: "allow",
  push: "ask", mcp: "default", secrets: "deny", control: "deny", delete: "ask",
};

describe("releaser matrix row", () => {
  for (const preset of PRESET_NAMES) {
    test(`${preset}: the row is the same, and no other row changes`, () => {
      const policy = policyConfig(preset, { coder: { shell: "deny" } });
      const rows = effectivePolicy({ ...baseConfig(), policy });
      expect(matrixOf(rows).releaser).toEqual(RELEASER_ROW as never);
      const without = matrixOf(effectivePolicy({ ...baseConfig({ disabledRoles: ["releaser"] }), policy }));
      const { releaser: _row, ...others } = matrixOf(rows);
      expect(others).toEqual(without);
    });
  }

  test("a stored override on a row called releaser still applies; its other cells stay the preset's", () => {
    const rows = effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced", { releaser: { shell: "ask", push: "allow" } }) });
    expect(matrixOf(rows).releaser).toEqual({ ...RELEASER_ROW, shell: "ask", push: "allow" } as never);
  });

  test("role: sonnet, red (unused by every other preset), Read/Grep/Glob/Bash, no extra paths", () => {
    const role = PRESET_ROLES.find((r) => r.name === "releaser")!;
    expect(role).toMatchObject({ model: "sonnet", color: "red", tools: ["Read", "Grep", "Glob", "Bash"] });
    const colors = PRESET_ROLES.map((r) => r.color);
    expect(new Set(colors).size).toBe(colors.length);
    const row = effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced") }).find((r) => r.row === "releaser")!;
    expect(row.extraPaths).toBeUndefined();
    for (const rule of ["Never retag, force-push", "Never skip a failing check", "never rewrite a command to get past a block", "PASS or FAIL", "owner release order"]) {
      expect([rule, role.prompt.includes(rule)]).toEqual([rule, true]);
    }
    expect(PRESET_ROLES.find((r) => r.name === "manager")!.prompt).toContain("goes to the releaser, only on an owner release order");
  });
});

describe("releaser and owner orders", () => {
  const snap = () => snapshotFor("balanced", {}, { workersAskManager: true });
  const run = (tool: string, input: unknown) =>
    decide({ agent_id: "a1", agent_type: "releaser", tool_name: tool, tool_input: input, cwd: ctx.home, session_id: SID }, snap(), nodePolicyFs, { HOME: ctx.home });
  const PUSH = { command: "git push origin main" };

  test("edit is blocked, local git and tests are allowed, push goes to the manager", () => {
    expect(run("Edit", { file_path: join(ctx.home, "x.ts") }).decision).toBe("deny");
    expect(run("Bash", { command: "git commit -m x" }).decision).toBe("allow");
    expect(run("Bash", { command: "git tag v1.0.0" }).decision).toBe("allow");
    expect(run("Bash", { command: "bun test" }).decision).toBe("allow");
    expect(run("Bash", PUSH).rule).toBe("to-manager:role:releaser.push");
  });

  test("an owner push order in its session lifts push; another session's order does not", () => {
    writeOrder("99999999-2222-4333-8444-555555555555", ["push"], { source: "host", now: Date.now() });
    expect(run("Bash", PUSH).rule).toBe("to-manager:role:releaser.push");
    writeOrder(SID, ["push"], { source: "host", now: Date.now() });
    expect(run("Bash", PUSH)).toMatchObject({ decision: "allow", rule: "order-worker:push" });
  });

  test("an order never lifts a block: secrets and control stay denied", () => {
    writeOrder(SID, ["push", "control"], { source: "host", now: Date.now() });
    expect(run("Read", { file_path: join(ctx.home, "project", ".env") }).decision).toBe("deny");
    expect(run("Monitor", { ws: { url: "ws://localhost:5757/api/ws" } }).decision).toBe("deny");
  });
});

describe("releaser install and upgrade", () => {
  const target = () => resolveTarget("user");

  test("fresh install writes releaser.md with its model, colour and tools; the manager lists it", async () => {
    await install(target(), await loadConfig());
    const body = readFileSync(releaserFile(), "utf8");
    expect(body).toContain("name: releaser\n");
    expect(body).toContain("model: sonnet\n");
    expect(body).toContain("color: red\n");
    expect(body).toContain("tools: Read, Grep, Glob, Bash\n");
    expect(readFileSync(join(agentsDir(), "manager.md"), "utf8")).toContain("releaser");
  });

  test("upgrade from an install without releaser: only releaser is created, every other file is unchanged", async () => {
    const t = target();
    await install(t, await loadConfig());
    const manifest = await loadManifest();
    const rec = manifest.installs[t.settingsPath]!;
    delete rec.files[releaserFile()];
    await saveManifest(manifest);
    rmSync(releaserFile());
    const ops = await install(t, await loadConfig());
    expect(ops.filter((o) => o.op === "create" && o.path.endsWith(".md")).map((o) => o.path)).toEqual([releaserFile()]);
    expect(ops.filter((o) => o.path.endsWith(".md") && o.op !== "create" && o.op !== "unchanged")).toEqual([]);
  });

  test("a user's own releaser.md: install does not stop, the file and settings are left alone, no row, listed as skipped", async () => {
    mkdirSync(agentsDir(), { recursive: true });
    writeFileSync(releaserFile(), "my own releaser");
    const t = target();
    const ops = await install(t, await loadConfig());
    expect(ops).toContainEqual({ path: releaserFile(), op: "skipped" });
    expect(readFileSync(releaserFile(), "utf8")).toBe("my own releaser");
    expect(existsSync(join(agentsDir(), "coder.md"))).toBe(true);
    expect(formatOps(ops)).toContain("your own agent file: left alone");
    const manifest = await loadManifest();
    expect(manifest.installs[t.settingsPath]!.skipped).toEqual(["releaser"]);
    expect(manifest.installs[t.settingsPath]!.files[releaserFile()]).toBeUndefined();
    expect(readFileSync(join(agentsDir(), "manager.md"), "utf8")).not.toContain("**releaser**");
    const rows = effectivePolicy({ ...baseConfig(), policy: policyConfig("balanced") }, skippedPresets(manifest)).map((r) => r.row);
    expect(rows).not.toContain("releaser");
    expect(rows).toContain("steward");
    // again, and with --force: still skipped, still untouched
    await install(t, await loadConfig());
    await install(t, await loadConfig(), { force: true });
    expect(readFileSync(releaserFile(), "utf8")).toBe("my own releaser");
  });

  test("every other preset keeps the conflict behaviour", async () => {
    mkdirSync(agentsDir(), { recursive: true });
    writeFileSync(releaserFile(), "my own releaser");
    writeFileSync(join(agentsDir(), "coder.md"), "my own coder");
    await expect(install(target(), await loadConfig())).rejects.toThrow("not managed by claude-manager");
    expect(readFileSync(releaserFile(), "utf8")).toBe("my own releaser");
  });

  test("uninstall after a skip leaves the user's file", async () => {
    mkdirSync(agentsDir(), { recursive: true });
    writeFileSync(releaserFile(), "my own releaser");
    await install(target(), await loadConfig());
    const { uninstall } = await import("../src/install/uninstall.service.ts");
    await uninstall(target());
    expect(readFileSync(releaserFile(), "utf8")).toBe("my own releaser");
  });
});

describe("a custom role already called releaser", () => {
  const custom = { tier: "basic" as const, description: "my release helper" };
  const config = () => baseConfig({ customRoles: { releaser: custom } });

  test("wins over the preset: one role, custom, with its own tier row and no preset releaser row", () => {
    const roles = resolveRoles(config()).filter((r) => r.name === "releaser");
    expect(roles).toHaveLength(1);
    expect(roles[0]).toMatchObject({ source: "custom", tier: "basic", description: "my release helper" });
    const rows = effectivePolicy({ ...config(), policy: policyConfig("balanced") });
    expect(rows.filter((r) => r.row === "releaser")).toHaveLength(1);
    const row = rows.find((r) => r.row === "releaser")!;
    expect(row.kind).toBe("custom");
    expect(matrixOf(rows).releaser).not.toEqual(RELEASER_ROW as never);
    expect(row.cells.edit.decision).toBe("allow"); // the basic-tier (writer) template, not the preset's deny
  });

  test("it can be deleted like any custom role, and the preset inherits neither its cells nor its paths", () => {
    const rows = effectivePolicy({ ...config(), policy: policyConfig("balanced", { releaser: { shell: "ask" } }) });
    expect(rows.find((r) => r.row === "releaser")!.cells.shell).toEqual({ decision: "ask", source: "override" });
    const policy = { ...policyConfig("balanced", { releaser: { push: "allow" }, coder: { shell: "deny" } }), extraPaths: { releaser: ["~/a/**"], steward: ["~/b/**"] } };
    const next = removeRole({ ...config(), policy }, "releaser", { version: 1, installs: {} });
    expect(next.policy).toMatchObject({ overrides: { coder: { shell: "deny" } }, extraPaths: { steward: ["~/b/**"] } });
    expect(matrixOf(effectivePolicy(next)).releaser).toEqual(RELEASER_ROW as never);
    expect(effectivePolicy(next).find((r) => r.row === "releaser")!.extraPaths).toBeUndefined();
    expect(Object.keys(next.customRoles)).toEqual([]);
    expect(resolveRoles(next).find((r) => r.name === "releaser")?.source).toBe("preset");
  });

  test("install writes the custom role's file", async () => {
    const cfg = await loadConfig();
    cfg.customRoles.releaser = custom;
    await install(resolveTarget("user"), cfg);
    expect(readFileSync(releaserFile(), "utf8")).toContain("my release helper");
  });
});
