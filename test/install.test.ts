import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { sha256 } from "../src/storage/json.file.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { useTempHome } from "./test.home.ts";
import { expectMode } from "./test.platform.ts";

const ctx = useTempHome();
const settingsFile = () => join(ctx.claude, "settings.json");
const agentsDir = () => join(ctx.claude, "agents");
const readSettings = () => JSON.parse(readFileSync(settingsFile(), "utf8"));

describe("install / uninstall", () => {
  test("fresh install writes 14 roles + tier env, uninstall leaves nothing", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    expect(readdirSync(agentsDir()).sort()).toEqual(
      ["architect.md", "central.md", "coder.md", "critic.md", "debugger.md", "manager.md", "releaser.md", "researcher.md", "reviewer.md", "seo.md", "steward.md", "tester.md", "toolsmith.md", "writer.md"],
    );
    expect(readSettings().env).toEqual({
      ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-5-5",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "claude-haiku-5-5",
    });
    await uninstall(target);
    expect(readdirSync(agentsDir())).toEqual([]);
    expect(existsSync(settingsFile())).toBe(false);
  });

  test("steward.md installs with its model, tools and the backup and diff rules", async () => {
    await install(resolveTarget("user"), await loadConfig());
    const body = readFileSync(join(agentsDir(), "steward.md"), "utf8");
    expect(body).toContain("name: steward\n");
    expect(body).toContain("model: sonnet\n");
    expect(body).toContain("tools: Read, Grep, Glob, Edit, Write, Bash\n");
    expect(body).toContain("<file>.bak-YYYY-MM-DD");
    expect(body).toContain("diff -u <backup> <file>");
  });

  test("manager.md carries the Owner asleep section and its sha matches the manifest", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    const path = join(agentsDir(), "manager.md");
    const body = readFileSync(path, "utf8");
    expect(body).toContain("## Owner asleep");
    expect(body).toContain("SLEEP-REPORT: DONE");
    expect(body).toContain("## Authority");
    expect(body).toContain("`grant_worker`");
    expect(body).toContain("`request_policy_change`");
    expect(body).not.toContain("## Policy requests");
    expect(body).not.toContain("## Blocked workers");
    expect(body.indexOf("## Authority")).toBeGreaterThan(body.indexOf("SLEEP-REPORT: DONE"));
    const rec = Object.values((await loadManifest()).installs)[0]!;
    expect(rec.files[path]!.sha256).toBe(sha256(body));
  });

  test("uninstall restores pre-existing settings byte-for-byte", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{"theme":"dark",  "env": {"ANTHROPIC_DEFAULT_OPUS_MODEL":"mine", "FOO":"1"}}';
    writeFileSync(settingsFile(), original);
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    expect(readSettings().env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-opus-5-5");
    expect(readSettings().theme).toBe("dark");
    await install(target, await loadConfig()); // idempotent re-install keeps the original prev value
    await uninstall(target);
    expect(readFileSync(settingsFile(), "utf8")).toBe(original);
  });

  test("user edits after install are preserved by uninstall", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    const s = readSettings();
    s.model = "opus";
    s.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = "user-choice";
    writeFileSync(settingsFile(), JSON.stringify(s));
    await uninstall(target);
    expect(readSettings()).toEqual({ model: "opus", env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "user-choice" } });
  });

  test("foreign agent file is a conflict; --force backs it up and uninstall restores it", async () => {
    mkdirSync(agentsDir(), { recursive: true });
    const foreign = "---\nname: manager\ndescription: mine\n---\nmy own manager\n";
    writeFileSync(join(agentsDir(), "manager.md"), foreign);
    writeFileSync(join(agentsDir(), "mine.md"), "untouched");
    const target = resolveTarget("user");
    await expect(install(target, await loadConfig())).rejects.toThrow("--force");
    expect(existsSync(settingsFile())).toBe(false);
    await install(target, await loadConfig(), { force: true });
    expect(readFileSync(join(agentsDir(), "manager.md"), "utf8")).toContain("manager of a team");
    await uninstall(target);
    expect(readFileSync(join(agentsDir(), "manager.md"), "utf8")).toBe(foreign);
    expect(readFileSync(join(agentsDir(), "mine.md"), "utf8")).toBe("untouched");
  });

  test("edited managed file is kept on uninstall", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    writeFileSync(join(agentsDir(), "coder.md"), "my edit");
    const ops = await uninstall(target);
    expect(ops).toContainEqual({ path: join(agentsDir(), "coder.md"), op: "keep-modified" });
    expect(readFileSync(join(agentsDir(), "coder.md"), "utf8")).toBe("my edit");
  });

  test("dry-run writes nothing", async () => {
    const ops = await install(resolveTarget("user"), await loadConfig(), { dryRun: true });
    expect(ops.filter((o) => o.op === "create")).toHaveLength(17); // 14 roles + settings + the skill + /division
    expect(existsSync(ctx.claude)).toBe(false);
    expect(existsSync(ctx.app)).toBe(false);
  });

  test("--main-agent sets and reverts the agent key", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig(), { mainAgent: "manager" });
    expect(readSettings().agent).toBe("manager");
    await install(target, await loadConfig());
    expect(readSettings().agent).toBeUndefined();
    await expect(install(target, await loadConfig(), { mainAgent: "nope" })).rejects.toThrow("not an enabled role");
  });

  test("project scope writes under ./.claude", async () => {
    const target = resolveTarget("project", ctx.home);
    expect(target.settingsPath).toBe(join(ctx.home, ".claude", "settings.json"));
    expect(() => resolveTarget("global")).toThrow('invalid --scope "global"');
  });

  test("install adds the brain lifecycle groups; uninstall restores settings byte-for-byte beside the user's own hook", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"/usr/bin/true"}]}]},  "theme":"dark"}';
    writeFileSync(settingsFile(), original);
    const target = resolveTarget("user");
    await install(target, await loadConfig(), { mainAgent: "manager" });
    const hooks = readSettings().hooks;
    expect(Object.keys(hooks).sort()).toEqual(["PermissionRequest", "PostToolUse", "PreCompact", "SessionEnd", "SessionStart", "Stop", "SubagentStart", "SubagentStop", "UserPromptSubmit"]);
    expect(hooks.SessionStart).toHaveLength(2);
    expect(hooks.SessionStart[0].hooks[0].command).toBe("/usr/bin/true");
    const ours = (e: string) => hooks[e].at(-1).hooks[0];
    expect(ours("SessionStart").args.slice(-4)).toEqual(["hook", "session-start", "--main", "manager"]);
    expect(hooks.Stop[0].hooks[0].async).toBe(true); // brain stop: background
    expect(ours("SessionEnd").async).toBeUndefined();
    const [identity, watch] = hooks.SubagentStart.map((g: { hooks: { args: string[] }[] }) => g.hooks[0]);
    expect(identity.args.slice(-2)).toEqual(["hook", "subagent-start"]);
    expect(watch.args.slice(-2)).toEqual(["hook", "subagent-beat"]); // start beat: its own group, beside identity
    expect(watch.asyncRewake).toBeUndefined(); // spike S1: asyncRewake did not wake the main session
    // Verification (critic item 5): new sync groups beside the async beat and brain groups, which stay.
    const [beatStop, verifyStop] = hooks.SubagentStop.map((g: { hooks: { args: string[]; async?: boolean }[] }) => g.hooks[0]);
    expect(beatStop).toMatchObject({ async: true, args: expect.arrayContaining(["hook", "subagent-stop"]) });
    expect(verifyStop.args.slice(-4)).toEqual(["hook", "verify-subagent", "--main", "manager"]);
    expect(verifyStop.async).toBeUndefined();
    const [brainStop, gate] = hooks.Stop.map((g: { hooks: { args: string[]; async?: boolean }[] }) => g.hooks[0]);
    expect(brainStop.args).toContain("stop");
    expect(gate).toMatchObject({ args: expect.arrayContaining(["hook", "verify-stop", "--main", "manager"]) });
    expect(gate.async).toBeUndefined();
    expect(hooks.PostToolUse).toHaveLength(1);
    expect(hooks.PostToolUse[0].matcher).toBe("Agent|Task");
    expect(hooks.PostToolUse[0].hooks[0].args).toEqual(expect.arrayContaining(["hook", "verify-post"]));
    expect(hooks.PostToolUse[0].hooks[0].async).toBeUndefined();
    expect(ours("UserPromptSubmit")).toMatchObject({ args: expect.arrayContaining(["hook", "prompt-context"]) });
    expect(ours("UserPromptSubmit").async).toBeUndefined(); // sync: its context must reach the prompt
    expect(Object.values((await loadManifest()).installs)[0]!.hooks).toHaveLength(13); // eleven brain lifecycle and verification groups + two notification-sound groups (sounds.install.test.ts)
    await install(target, await loadConfig(), { mainAgent: "manager" }); // idempotent: no duplicates
    expect(readSettings().hooks.SessionStart).toHaveLength(2);
    await uninstall(target);
    expect(readFileSync(settingsFile(), "utf8")).toBe(original);
  });

  test("uninstall removes the lifecycle groups when there was no settings file", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    expect(readSettings().hooks.PreCompact).toHaveLength(1);
    await uninstall(target);
    expect(existsSync(settingsFile())).toBe(false);
  });

  test("a tier env key the owner edited after install is a conflict on re-apply; --force overwrites it", async () => {
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    const s = readSettings();
    s.env.ANTHROPIC_DEFAULT_OPUS_MODEL = "owner-choice";
    writeFileSync(settingsFile(), JSON.stringify(s));
    const conflict = { path: `${settingsFile()} (env.ANTHROPIC_DEFAULT_OPUS_MODEL)`, op: "conflict" } as const;
    expect(await install(target, await loadConfig(), { dryRun: true })).toContainEqual(conflict);
    await expect(install(target, await loadConfig())).rejects.toThrow("(env.ANTHROPIC_DEFAULT_OPUS_MODEL)");
    expect(readSettings().env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("owner-choice");
    // An unchanged key and one the owner set to the value we want are not conflicts.
    s.env.ANTHROPIC_DEFAULT_OPUS_MODEL = "claude-opus-5-5";
    writeFileSync(settingsFile(), JSON.stringify(s));
    expect((await install(target, await loadConfig(), { dryRun: true })).some((o) => o.op === "conflict")).toBe(false);
    s.env.ANTHROPIC_DEFAULT_OPUS_MODEL = "owner-choice";
    writeFileSync(settingsFile(), JSON.stringify(s));
    await install(target, await loadConfig(), { force: true });
    expect(readSettings().env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-opus-5-5");
  });

  test("a symlinked settings.json stays a link through install and uninstall; its target gets the writes", async () => {
    const real = join(ctx.home, "dotfiles", "claude-settings.json");
    mkdirSync(join(ctx.home, "dotfiles"), { recursive: true });
    mkdirSync(ctx.claude, { recursive: true });
    const original = '{"theme":"dark"}';
    writeFileSync(real, original, { mode: 0o600 });
    symlinkSync(real, settingsFile());
    const target = resolveTarget("user");
    await install(target, await loadConfig());
    expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8")).env.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe("claude-opus-5-5");
    expectMode(real, 0o600); // the file mode is kept
    await uninstall(target);
    expect(lstatSync(settingsFile()).isSymbolicLink()).toBe(true);
    expect(readFileSync(real, "utf8")).toBe(original);
  });

  test("invalid settings.json is reported, not overwritten", async () => {
    mkdirSync(ctx.claude, { recursive: true });
    writeFileSync(settingsFile(), "{ // comment\n}");
    await expect(install(resolveTarget("user"), await loadConfig())).rejects.toThrow("strict JSON");
    expect(readFileSync(settingsFile(), "utf8")).toBe("{ // comment\n}");
  });
});
