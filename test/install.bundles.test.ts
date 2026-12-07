import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfig, parseConfig } from "../src/config/config.store.ts";
import { isBundleEdited, planBundles, renameSkill } from "../src/install/install.bundles.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { writeBlob } from "../src/market/market.cache.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const skillDir = () => join(ctx.claude, "skills", "shooter");
const SKILL = "---\nname: screenshot\ndescription: Take shots\n---\n# Run\nUse scripts/shot.mjs\n";
const SCRIPT = "console.log('shot');\n";

type F = { path: string; sha256: string; mode: "0644" | "0755" };
async function blob(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  await writeBlob(sha256Hex(bytes), bytes);
  return sha256Hex(bytes);
}
async function files(extra: F[] = []): Promise<F[]> {
  return [
    { path: "SKILL.md", sha256: await blob(SKILL), mode: "0644" },
    { path: "scripts/shot.mjs", sha256: await blob(SCRIPT), mode: "0755" },
    ...extra,
  ];
}
async function hired(list: F[]): Promise<Config> {
  const config = await loadConfig();
  config.customRoles.shooter = {
    tier: "work", description: "Takes shots",
    origin: { source: "market", ref: "m/a/shooter", upstreamSha256: "x", hiredAt: "2026-01-01T00:00:00Z", files: list },
  };
  return config;
}

describe("install.bundles", () => {
  test("writes the folder with content, modes and the SKILL.md name rewrite", async () => {
    await install(resolveTarget("user"), await hired(await files()));
    expect(readFileSync(join(skillDir(), "SKILL.md"), "utf8")).toBe(SKILL.replace("name: screenshot", "name: shooter"));
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT);
    if (process.platform !== "win32") {
      expect(lstatSync(join(skillDir(), "scripts", "shot.mjs")).mode & 0o777).toBe(0o755);
      expect(lstatSync(join(skillDir(), "SKILL.md")).mode & 0o777).toBe(0o644);
    }
    expect(Object.keys((await loadManifest()).installs[resolveTarget("user").settingsPath]!.bundles!)).toEqual(["shooter"]);
    expect(existsSync(join(ctx.claude, ".cm-staging"))).toBe(false);
  });

  test("a folder edited between plan and swap is preserved and nothing is replaced", async () => {
    const target = resolveTarget("user");
    await install(target, await hired(await files()));
    const prior = (await loadManifest()).installs[target.settingsPath]!.bundles;
    const next = await hired([{ path: "SKILL.md", sha256: await blob(`${SKILL}more\n`), mode: "0644" }]);
    const plan = await planBundles(target.settingsPath, next, ["shooter"], prior);
    writeFileSync(join(skillDir(), "scripts", "shot.mjs"), "// mine\n");
    await expect(plan.steps[0]!.run!()).rejects.toThrow("changed while the install ran");
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe("// mine\n");
    expect(existsSync(join(ctx.claude, ".cm-staging"))).toBe(false);
  });

  test("a missing cache blob is a warning, not an error: an unchanged folder needs no blob and an install goes on", async () => {
    const target = resolveTarget("user");
    const config = await hired(await files());
    await install(target, config);
    const prior = (await loadManifest()).installs[target.settingsPath]!.bundles;
    rmSync(join(ctx.app, "market", "blobs", config.customRoles.shooter!.origin!.files![1]!.sha256));
    const same = await planBundles(target.settingsPath, config, ["shooter"], prior);
    expect(same.warnings).toEqual([]);
    expect(same.ops.map((o) => o.op)).toEqual(["unchanged"]);
    const other = await hired([{ path: "SKILL.md", sha256: await blob(`${SKILL}more\n`), mode: "0644" }, { path: "scripts/shot.mjs", sha256: config.customRoles.shooter!.origin!.files![1]!.sha256, mode: "0755" }]);
    await expect(install(target, other)).resolves.toBeDefined(); // unrelated work is not blocked
    const plan = await planBundles(target.settingsPath, other, ["shooter"], prior);
    expect(plan.warnings[0]).toContain("left as it is");
    expect(plan.warnings[0]).toContain("market update");
    expect(plan.record!.shooter).toEqual(prior!.shooter!);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe(SCRIPT);
  });

  test("a mode-only change is applied", async () => {
    if (process.platform === "win32") return;
    const target = resolveTarget("user");
    const list = await files();
    await install(target, await hired(list));
    const next = await hired(list.map((f) => (f.path === "scripts/shot.mjs" ? { ...f, mode: "0644" as const } : f)));
    await install(target, next);
    expect(lstatSync(join(skillDir(), "scripts", "shot.mjs")).mode & 0o777).toBe(0o644);
  });

  test("renameSkill keeps CRLF and rewrites only the front-matter name line", () => {
    const text = "---\r\nname: screenshot\r\ndescription: x\r\n---\r\nname: body stays\r\n";
    expect(renameSkill(text, "shooter")).toBe("---\r\nname: shooter\r\ndescription: x\r\n---\r\nname: body stays\r\n");
  });

  test("a project install skips a bundled agent with a warning and installs the rest", async () => {
    const config = await hired(await files());
    config.customRoles.plain = { tier: "work", description: "No skill" };
    const lines: string[] = [];
    const write = process.stderr.write;
    process.stderr.write = ((l: string) => (lines.push(l), true)) as typeof process.stderr.write;
    try { await install(resolveTarget("project", join(ctx.home, "proj")), config); } finally { process.stderr.write = write; }
    expect(lines.join("")).toContain("shooter includes a skill; it's installed at user scope only");
    expect(existsSync(join(ctx.home, "proj", ".claude", "agents", "shooter.md"))).toBe(false);
    expect(existsSync(join(ctx.home, "proj", ".claude", "agents", "plain.md"))).toBe(true);
    expect(existsSync(join(ctx.home, "proj", ".claude", "skills"))).toBe(false);
  });

  test("an unrecorded folder is foreign: refused with a hint for --as", async () => {
    mkdirSync(skillDir(), { recursive: true });
    writeFileSync(join(skillDir(), "SKILL.md"), "mine\n");
    await expect(install(resolveTarget("user"), await hired(await files()))).rejects.toThrow("--as");
    expect(readFileSync(join(skillDir(), "SKILL.md"), "utf8")).toBe("mine\n");
  });

  test("detects an edited folder and does not overwrite it", async () => {
    const target = resolveTarget("user");
    await install(target, await hired(await files()));
    const rec = (await loadManifest()).installs[target.settingsPath]!.bundles!.shooter!;
    expect(await isBundleEdited(rec)).toBe(false);
    writeFileSync(join(skillDir(), "scripts", "shot.mjs"), "// mine\n");
    expect(await isBundleEdited(rec)).toBe(true);
    const next = await hired([...(await files()).slice(0, 1), { path: "scripts/shot.mjs", sha256: await blob("new\n"), mode: "0755" }]);
    const plan = await planBundles(target.settingsPath, next, ["shooter"], { shooter: rec });
    expect(plan.conflicts).toEqual(["shooter"]);
    expect(plan.steps.every((s) => !s.run)).toBe(true);
    await install(target, next);
    expect(readFileSync(join(skillDir(), "scripts", "shot.mjs"), "utf8")).toBe("// mine\n");
  });

  test("uninstall removes a pristine folder and keeps an edited one", async () => {
    const target = resolveTarget("user");
    await install(target, await hired(await files()));
    await uninstall(target);
    expect(existsSync(skillDir())).toBe(false);
    await install(target, await hired(await files()));
    writeFileSync(join(skillDir(), "SKILL.md"), "edited\n");
    const ops = await uninstall(target);
    expect(ops.some((o) => o.path === skillDir() && o.op === "keep-modified")).toBe(true);
    expect(readFileSync(join(skillDir(), "SKILL.md"), "utf8")).toBe("edited\n");
  });

  test("dropping the role removes its pristine folder on the next render", async () => {
    const target = resolveTarget("user");
    const config = await hired(await files());
    await install(target, config);
    delete config.customRoles.shooter;
    await install(target, config);
    expect(existsSync(skillDir())).toBe(false);
    expect((await loadManifest()).installs[target.settingsPath]!.bundles).toBeUndefined();
  });

  test("a path-traversal entry in origin.files is refused", async () => {
    const bad = await hired([...(await files()), { path: "../../evil.md", sha256: await blob("x"), mode: "0644" }]);
    await expect(install(resolveTarget("user"), bad)).rejects.toThrow("is refused");
    expect(existsSync(skillDir())).toBe(false);
    expect(existsSync(join(ctx.home, "evil.md"))).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a symlink at the target is not followed", async () => {
    const outside = join(ctx.home, "outside");
    mkdirSync(outside);
    mkdirSync(join(ctx.claude, "skills"), { recursive: true });
    symlinkSync(outside, skillDir());
    await expect(install(resolveTarget("user"), await hired(await files()))).rejects.toThrow("--as");
    expect(readdirSync(outside)).toEqual([]);
  });

  test("an older config without origin.files still loads", () => {
    const old = JSON.stringify({ customRoles: { a: { tier: "basic", description: "d", origin: { source: "market", ref: "m/a/a", upstreamSha256: "x", hiredAt: "t" } } } });
    expect(parseConfig(old, "config.json").customRoles.a!.origin!.files).toBeUndefined();
    const withFiles = JSON.stringify({ customRoles: { a: { tier: "basic", description: "d", origin: { source: "market", ref: "r", upstreamSha256: "x", hiredAt: "t", files: [] } } } });
    expect(parseConfig(withFiles, "config.json").customRoles.a!.origin!.files).toEqual([]);
  });
});
