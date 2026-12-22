import { devNull } from "node:os";
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { StaleConfigError } from "../src/config/config.apply.ts";
import { type Config, configPath, loadConfig } from "../src/config/config.store.ts";
import { loadManifest, saveManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, previewPolicy } from "../src/policy/policy.apply.ts";
import { effectivePolicy } from "../src/policy/policy.effective.ts";
import { canApplyHook, DEV_POLICY_ENV, HOOK_MATCHER, hookCommand, hookSource, messageLockHook, SOURCE_HOOK_ERROR } from "../src/policy/policy.hook.ts";
import {
  setCell, setOverrides, setProtect, setTestCommands,
} from "../src/policy/policy.service.ts";
import { disablePolicy } from "./policy.eval.fixture.ts";
import { policySnapshotPath as compiledPolicyPath } from "../src/policy/policy.paths.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { useTempHome } from "./test.home.ts";
import { isWin } from "./test.platform.ts";

const ctx = useTempHome();
const userSettings = () => join(ctx.claude, "settings.json");
const read = (p: string) => (existsSync(p) ? readFileSync(p, "utf8") : undefined);
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const balanced = (c: Config) => setProtect(c, "ask");
const installUser = async () => install(resolveTarget("user"), await loadConfig());
const reasonOf = async (fn: () => unknown) => {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return { reason: (err as CliError).reason, message: (err as CliError).message };
  }
  throw new Error("expected a CliError");
};

describe("pure transforms", () => {
  test("the guarded cells ask while protection is on and are left alone while off; an owner cell wins in every mode", async () => {
    for (const mode of ["off", "ask", "manager"] as const) {
      for (const r of effectivePolicy(setProtect(await loadConfig(), mode))) {
        for (const [cap, cell] of Object.entries(r.cells)) {
          const want = mode !== "off" && ["push", "delete", "secrets", "control"].includes(cap) ? "ask" : "default";
          expect([r.row, cap, cell]).toEqual([r.row, cap, { decision: want, source: "preset" }]);
        }
      }
    }
    const config = balanced(await loadConfig());
    const pushOf = (c: Config, row: string) => effectivePolicy(c).find((r) => r.row === row)!.cells.push;
    const set = setCell(config, "coder", "push", "allow");
    expect(set.policy!.overrides).toEqual({ coder: { push: "allow" } });
    expect(pushOf(set, "coder")).toEqual({ decision: "allow", source: "override" });
    expect(pushOf(setOverrides(config, { main: { push: "allow" } }), "main").decision).toBe("allow");
    // A decision outside allow|ask|deny|default is still refused.
    expect((await reasonOf(() => setCell(config, "coder", "push", "always"))).reason).toBe("invalid");
    expect((await reasonOf(() => setOverrides(config, { coder: { push: "yes" } }))).reason).toBe("invalid");
  });

  test("setCell stores every value set by hand, also one equal to the mode's rule; only default clears it; unknown row is 404", async () => {
    const config = balanced(await loadConfig());
    const set = setCell(config, "coder", "push", "allow");
    expect(set.policy!.overrides).toEqual({ coder: { push: "allow" } });
    const asked = setCell(set, "coder", "push", "ask");
    expect(asked.policy!.overrides).toEqual({ coder: { push: "ask" } });
    expect(setProtect(asked, "off").policy!.overrides).toEqual({ coder: { push: "ask" } }); // a mode change keeps it
    expect(setCell(asked, "coder", "push", "default").policy!.overrides).toEqual({});
    expect(setCell(setOverrides(config, { coder: { push: "default" } }), "coder", "push", "default").policy!.overrides).toEqual({});
    expect(setCell(config, "coder", "edit", "default").policy!.overrides).toEqual({});
    expect((await reasonOf(() => setCell(config, "nobody", "edit", "ask"))).reason).toBe("not_found");
    expect((await reasonOf(() => setCell(config, "coder", "fly", "ask"))).reason).toBe("invalid");
    expect(config.policy!.overrides).toEqual({});
  });

  test("a mode change keeps the cells and testCommands; disable needs a policy; a 2.x field or a bad mode is refused", async () => {
    const base = await loadConfig();
    expect((await reasonOf(() => disablePolicy(base))).reason).toBe("conflict");
    const custom = setTestCommands(setCell(balanced(base), "coder", "shell", "allow"), ["make check"]);
    const next = setProtect(custom, "manager");
    expect(next.policy).toEqual({ enabled: true, protect: "manager", scope: "user", overrides: { coder: { shell: "allow" } }, testCommands: ["make check"] });
    expect((await reasonOf(() => setTestCommands(next, ["bun test; rm x"]))).reason).toBe("invalid");
    expect(setProtect(disablePolicy(next), "manager").policy).toEqual(next.policy);
    for (const extra of [{ workersAskManager: true }, { preset: "balanced" }, { protect: "strict" }]) {
      expect((await reasonOf(() => setCell({ ...next, policy: { ...next.policy!, ...extra } as never }, "coder", "shell", "ask"))).reason).toBe("invalid");
    }
  });

  test("hookSource and canApplyHook agree with what hookCommand enforces", () => {
    expect(hookSource("/opt/bin/claude-manager")).toBe("binary");
    expect(hookSource("/usr/local/bin/bun")).toBe("source");
    expect(hookSource("/usr/local/bin/bun.exe")).toBe("source");
    const saved = process.env[DEV_POLICY_ENV];
    try {
      delete process.env[DEV_POLICY_ENV];
      expect(canApplyHook()).toBe(false); // tests run under bun
      process.env[DEV_POLICY_ENV] = "1";
      expect(canApplyHook()).toBe(true);
    } finally {
      if (saved === undefined) delete process.env[DEV_POLICY_ENV];
      else process.env[DEV_POLICY_ENV] = saved;
    }
  });

  test("hook command: compiled binary vs running from source (refused without the dev opt-in, hardened with it)", async () => {
    // Windows wraps the binary in cmd.exe instead of /usr/bin/env (hook.command.form.test.ts).
    if (!isWin) expect(hookCommand("/opt/bin/claude-manager")).toEqual({ command: "/usr/bin/env", args: ["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", "/opt/bin/claude-manager", "hook", "pre-tool-use"] });
    expect(hookCommand("/opt/bin/claude-manager", false, ["mcp", "serve"])).toEqual({ command: "/opt/bin/claude-manager", args: ["mcp", "serve"] }); // not a hook
    const saved = { node: process.env.NODE_ENV, dev: process.env[DEV_POLICY_ENV] };
    delete process.env.NODE_ENV;
    delete process.env[DEV_POLICY_ENV];
    try {
      expect(await reasonOf(() => hookCommand("/usr/local/bin/bun"))).toEqual({ reason: "conflict", message: SOURCE_HOOK_ERROR });
      const dev = hookCommand("/usr/local/bin/bun", true);
      expect(dev.command).toBe("/usr/local/bin/bun");
      expect(dev.args).toEqual([`--config=${devNull}`, "--no-env-file", join(import.meta.dir, "..", "src", "cli.ts"), "hook", "pre-tool-use"]);
      process.env[DEV_POLICY_ENV] = "1";
      expect(hookCommand("/usr/local/bin/bun").args).toEqual(dev.args);
    } finally {
      process.env.NODE_ENV = saved.node;
      if (saved.dev === undefined) delete process.env[DEV_POLICY_ENV];
      else process.env[DEV_POLICY_ENV] = saved.dev;
    }
  });
});

describe("applyPolicy", () => {
  test("409 without an install, nothing written", async () => {
    const err = await reasonOf(() => applyPolicy(balanced));
    expect(err.reason).toBe("conflict");
    expect(err.message).toContain('Run "claude-manager install --scope user" first');
    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(compiledPolicyPath())).toBe(false);
  });

  test("preview equals apply: same changes, same snapshot, and every planned add is on disk", async () => {
    await installUser();
    const preview = await previewPolicy(balanced(await loadConfig()));
    const result = await applyPolicy(balanced, { expectedEtag: preview.etag });
    expect(result.plan.changes).toEqual(preview.changes);
    expect(json(compiledPolicyPath())).toEqual(preview.snapshot!);
    const settings = json(userSettings());
    expect(settings.permissions).toBeUndefined();
    const lock = messageLockHook().group;
    expect(settings.hooks.PreToolUse).toEqual([preview.hook, lock]);
    // The owner's preview lists both groups, each once.
    expect(preview.changes.filter((c) => c.list === "hooks.PreToolUse").map((c) => c.value)).toEqual([preview.hook, lock]);
    expect(preview.hook!.matcher).toBe(HOOK_MATCHER);
    expect(preview.changes.every((c) => c.path === userSettings() && c.op === "add")).toBe(true);
    const manifest = await loadManifest();
    expect(manifest.policy!.compiledPath).toBe(compiledPolicyPath());
    expect(manifest.policy!.hook).toEqual({ group: preview.hook });
    expect(Date.parse(manifest.policy!.appliedAt)).toBeGreaterThan(0);
    expect(result.etag).not.toBe(preview.etag);
  });

  test("no push ask rules are written (the hook enforces push); the owner's own rules stay", async () => {
    await installUser();
    const s0 = json(userSettings());
    writeFileSync(userSettings(), JSON.stringify({ ...s0, permissions: { ...s0.permissions, ask: ["Bash(docker push *)"] } })); // the owner's own rule
    await applyPolicy(balanced);
    expect(json(userSettings()).permissions.ask).toEqual(["Bash(docker push *)"]);
    await applyPolicy((c) => setCell(c, "coder", "push", "allow"));
    expect(json(userSettings()).permissions.ask).toEqual(["Bash(docker push *)"]);
  });

  test("re-apply replaces a hook group with an older matcher or older args instead of adding a second one", async () => {
    await installUser();
    await applyPolicy(balanced);
    const settings = json(userSettings());
    const old = { ...settings.hooks.PreToolUse[0], matcher: "Edit|Write|Bash|mcp__.*" };
    const lock = messageLockHook().group;
    writeFileSync(userSettings(), JSON.stringify({ ...settings, hooks: { PreToolUse: [old, lock] } }));
    const manifest = await loadManifest();
    // as recorded by an older version, from a source run: different matcher and args
    manifest.policy!.hook = { group: { ...old, hooks: [{ ...old.hooks[0], args: ["/old/src/cli.ts", "hook", "pre-tool-use"] }] } };
    await saveManifest(manifest);
    await applyPolicy(balanced);
    expect(json(userSettings()).hooks.PreToolUse).toEqual([lock, { ...old, matcher: HOOK_MATCHER }]); // the replaced group is re-appended
  });

  test("stale etag (settings or config edited after preview) is StaleConfigError", async () => {
    await installUser();
    const { etag } = await previewPolicy(balanced(await loadConfig()));
    writeFileSync(userSettings(), readFileSync(userSettings(), "utf8").replace("{", '{ "theme": "dark",'));
    expect(applyPolicy(balanced, { expectedEtag: etag })).rejects.toBeInstanceOf(StaleConfigError);
    expect(existsSync(compiledPolicyPath())).toBe(false);
  });

  // chmod 555 makes nothing read-only on Windows, so the write failure cannot be set up there.
  test.skipIf(process.getuid?.() === 0 || isWin)("write failure (read-only settings dir) rolls everything back", async () => {
    await installUser();
    const files = [configPath(), userSettings(), compiledPolicyPath(), join(ctx.app, "manifest.json")];
    const before = files.map(read);
    chmodSync(ctx.claude, 0o555);
    try {
      const err = await applyPolicy(balanced).then(() => null, (e: Error) => e);
      expect(err?.message).toStartWith("apply policy: write ");
      expect(err?.cause).toBeDefined();
    } finally {
      chmodSync(ctx.claude, 0o755);
    }
    expect(files.map(read)).toEqual(before);
  });

  test("re-apply over a hand-edited hook group replaces it instead of appending", async () => {
    await installUser();
    await applyPolicy(balanced);
    const applied = json(userSettings()).hooks.PreToolUse;
    expect(applied[1]).toEqual(messageLockHook().group);
    const edited = json(userSettings());
    edited.hooks.PreToolUse[0].hooks[0].timeout = 30;
    writeFileSync(userSettings(), JSON.stringify(edited));
    await applyPolicy(balanced);
    // The edited main group is gone, the fresh one is there once, and message-lock is not doubled.
    const groups = json(userSettings()).hooks.PreToolUse;
    expect(groups).toHaveLength(2);
    expect(groups).toEqual(expect.arrayContaining(applied));
    const again = await applyPolicy(balanced);
    expect(json(userSettings()).hooks.PreToolUse).toEqual(groups);
    expect(again.plan.changes.map((c) => c.op)).not.toContain("add");
  });

  test("disable then enable: settings back to the install's bytes, then the same policy again", async () => {
    await installUser();
    const installed = read(userSettings());
    await applyPolicy((c) => setCell(balanced(c), "coder", "shell", "allow"));
    const applied = [read(userSettings()), read(compiledPolicyPath())];
    const off = await applyPolicy(disablePolicy);
    expect(off.plan.changes.every((c) => c.op === "remove")).toBe(true);
    expect(read(userSettings())).toBe(installed);
    expect(existsSync(compiledPolicyPath())).toBe(false);
    expect((await loadManifest()).policy).toBeUndefined();
    expect((await loadConfig()).policy).toMatchObject({ enabled: false, overrides: { coder: { shell: "allow" } } });
    await applyPolicy(balanced);
    expect([read(userSettings()), read(compiledPolicyPath())]).toEqual(applied);
  });

  test("apply then uninstall leaves a pre-existing settings.json byte-identical", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{\n  "theme": "dark",\n  "permissions": { "deny": ["Read(**/.env)"], "allow": ["Bash(ls)"] }\n}';
    writeFileSync(userSettings(), original);
    await installUser();
    await applyPolicy(balanced);
    await uninstall(resolveTarget("user"));
    expect(read(userSettings())).toBe(original);
  });

  test("project scope writes settings.local.json at the git root only", async () => {
    const repo = join(ctx.home, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    await install(resolveTarget("project", repo), await loadConfig());
    const committed = join(repo, ".claude", "settings.json");
    const before = read(committed);
    const at = (projectDir: string) => (c: Config) => setProtect({ ...c, policy: undefined }, "ask", { scope: "project", projectDir });
    const { plan } = await applyPolicy(at(repo));
    const local = join(repo, ".claude", "settings.local.json");
    expect(plan.settingsPath).toBe(local);
    expect(json(local).permissions).toBeUndefined();
    expect(read(committed)).toBe(before);
    expect(existsSync(userSettings())).toBe(false);
    const sub = join(repo, "src");
    mkdirSync(sub);
    const err = await reasonOf(() => applyPolicy(at(sub)));
    expect(err).toEqual({ reason: "invalid", message: `${sub} is not a git root: project scope policy must live at the repository root` });
  });
});
