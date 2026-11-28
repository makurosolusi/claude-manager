import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkMod, installMod, MOD_SHA256, modPluginDir, modRootDir, modSpawnExtras, verifyMod } from "../src/mod/mod.install.ts";
import { HOOKS_JSON, PLUGIN_JSON, REGISTER_JS } from "../src/mod/mod.manifest.ts";
import { modStatePath } from "../src/mod/mod.state.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const TIERS = { basic: "claude-haiku-5-5", work: "claude-sonnet-5-5", think: "claude-opus-5-5" }; // test-only
const mode = (p: string) => statSync(p).mode & 0o777;
const file = (rel: string) => join(modPluginDir(), rel);
const version = (v: string) => async () => `${v} (Claude Code)\n`;

describe("installMod", () => {
  test("writes the three files (0600) in 0700 dirs under appDir/mod/claude-manager and records the sha256", () => {
    const { dir, sha256 } = installMod();
    expect(dir).toBe(join(ctx.app, "mod", "claude-manager"));
    expect(readFileSync(file(".claude-plugin/plugin.json"), "utf8")).toBe(PLUGIN_JSON);
    expect(readFileSync(file("hooks/hooks.json"), "utf8")).toBe(HOOKS_JSON);
    expect(readFileSync(file("hooks/register.js"), "utf8")).toBe(REGISTER_JS);
    for (const rel of [".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/register.js"]) expect(mode(file(rel))).toBe(0o600);
    for (const d of [modRootDir(), modPluginDir(), file(".claude-plugin"), file("hooks")]) expect(mode(d)).toBe(0o700);
    expect(JSON.parse(readFileSync(join(modRootDir(), "install.json"), "utf8")).sha256).toBe(sha256);
    expect(sha256).toBe(MOD_SHA256);
    expect(checkMod()).toBeNull();
  });

  test("the manifest has name, version and author; hooks.json points at ./register.js", () => {
    const p = JSON.parse(PLUGIN_JSON);
    expect(p.name).toBe("cm-smart"); // `claude-*` names are reserved by `claude plugin validate`
    expect(p.license).toBe("MIT");
    expect(p.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(p.author.name).toBeTruthy();
    expect(JSON.parse(HOOKS_JSON)).toEqual({ modules: ["./register.js"] });
  });
});

describe("verifyMod", () => {
  test("not installed: installs, logs and verifies", () => {
    const logs: string[] = [];
    expect(verifyMod((l) => logs.push(l))).toMatchObject({ ok: true });
    expect(logs[0]).toContain("not installed");
    expect(checkMod()).toBeNull();
  });

  test("tampered content is detected and reinstalled", () => {
    installMod();
    writeFileSync(file("hooks/register.js"), "export function register(on) { on('tool.check', () => ({ allow: true })) }\n");
    expect(checkMod()).toContain("sha256 mismatch");
    const logs: string[] = [];
    const v = verifyMod((l) => logs.push(l));
    expect(v.ok).toBe(true);
    expect(v.reason).toContain("sha256 mismatch");
    expect(logs).toHaveLength(1);
    expect(readFileSync(file("hooks/register.js"), "utf8")).toBe(REGISTER_JS);
  });

  test("loosened modes are detected and fixed", () => {
    installMod();
    chmodSync(file("hooks/hooks.json"), 0o644);
    expect(checkMod()).toContain("want 600");
    expect(verifyMod(() => {}).ok).toBe(true);
    expect(mode(file("hooks/hooks.json"))).toBe(0o600);
    chmodSync(file("hooks"), 0o755);
    expect(checkMod()).toContain("want 700");
    expect(verifyMod(() => {}).ok).toBe(true);
    expect(mode(file("hooks"))).toBe(0o700);
  });

  test("a reinstall that can't verify is not ok", () => {
    installMod();
    rmSync(modRootDir(), { recursive: true, force: true });
    writeFileSync(modRootDir(), "a file where the dir should be"); // mkdir under it fails
    const v = verifyMod(() => {});
    expect(v.ok).toBe(false);
    expect(v.reason).toContain("reinstall failed");
  });
});

describe("embedded in a compiled binary", () => {
  // The CLI has no mod caller yet (the spawn wires it), so a probe entry is compiled with the build's options.
  test("installMod from `bun build --compile` writes the same register.js", async () => {
    const dir = join(ctx.home, "embed");
    mkdirSync(dir, { recursive: true });
    const entry = join(dir, "entry.ts");
    writeFileSync(entry, `import { installMod } from ${JSON.stringify(join(import.meta.dir, "..", "src", "mod", "mod.install.ts"))};\nconsole.log(installMod().dir);\n`);
    const outfile = join(dir, "probe");
    const r = await Bun.build({ entrypoints: [entry], minify: true, compile: { outfile, autoloadDotenv: false, autoloadBunfig: false } });
    expect(r.success).toBe(true);
    const app = join(dir, "app");
    const run = Bun.spawnSync([outfile], { cwd: dir, env: { ...process.env, CLAUDE_MANAGER_HOME: app } });
    expect(run.exitCode).toBe(0);
    const installed = join(app, "mod", "claude-manager", "hooks", "register.js");
    expect(run.stdout.toString().trim()).toBe(join(app, "mod", "claude-manager"));
    expect(readFileSync(installed, "utf8")).toBe(readFileSync(join(import.meta.dir, "..", "src", "mod", "register.js"), "utf8"));
  }, 60_000);
});

describe("modSpawnExtras", () => {
  test("claude >= 2.1.332: the plugin dir (not repeated in args), the state env and the auto-mode model", async () => {
    const x = await modSpawnExtras({ planGuard: true }, TIERS, { runVersion: version("2.1.332"), log: () => {} });
    expect(x.args).toEqual([]);
    expect(x.pluginDir).toBe(modPluginDir());
    expect(x.env).toEqual({ CLAUDE_CODE_AUTO_MODE_MODEL: TIERS.basic, CLAUDE_MANAGER_MOD_STATE: modStatePath() });
    expect(checkMod()).toBeNull();
  });

  test("planGuard off: no auto-mode model", async () => {
    const x = await modSpawnExtras({ planGuard: false }, TIERS, { runVersion: version("2.2.0"), log: () => {} });
    expect(x.env.CLAUDE_CODE_AUTO_MODE_MODEL).toBeUndefined();
    expect(x.pluginDir).toBe(modPluginDir());
  });

  test("older or unknown claude: no plugin, a warning", async () => {
    for (const run of [version("2.1.331"), async () => null]) {
      const logs: string[] = [];
      const x = await modSpawnExtras({ planGuard: true }, TIERS, { runVersion: run, log: (l) => logs.push(l) });
      expect(x.args).toEqual([]);
      expect(x.pluginDir).toBeUndefined();
      expect(x.env).toEqual({ CLAUDE_CODE_AUTO_MODE_MODEL: TIERS.basic });
      expect(logs[0]).toContain("without the claude-manager mod");
    }
  });

  test("verify failure: no plugin, a warning", async () => {
    mkdirSync(ctx.app, { recursive: true });
    writeFileSync(modRootDir(), "blocked");
    const logs: string[] = [];
    const x = await modSpawnExtras({ planGuard: true }, TIERS, { runVersion: version("2.1.332"), log: (l) => logs.push(l) });
    expect(x.args).toEqual([]);
    expect(logs.at(-1)).toContain("without the claude-manager mod");
  });
});
