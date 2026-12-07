import { describe, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfig, parseConfig } from "../src/config/config.store.ts";
import { isBundleEdited, planBundles } from "../src/install/install.bundles.ts";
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

  test("a failure mid-write leaves the old folder intact", async () => {
    const config = await hired(await files());
    const target = resolveTarget("user");
    await install(target, config);
    const prior = (await loadManifest()).installs[target.settingsPath]!.bundles;
    const gone = await blob("vanishing\n");
    const next = await hired([
      { path: "SKILL.md", sha256: await blob(`${SKILL}more\n`), mode: "0644" },
      { path: "references/a.md", sha256: await blob("a\n"), mode: "0644" },
      { path: "references/b.md", sha256: gone, mode: "0644" },
    ]);
    const plan = await planBundles(target.settingsPath, next, ["shooter"], prior);
    rmSync(join(ctx.app, "market", "blobs", gone));
    await expect(plan.steps[0]!.run!()).rejects.toThrow("not in the market cache");
    expect(readFileSync(join(skillDir(), "SKILL.md"), "utf8")).toContain("name: shooter");
    expect(readdirSync(skillDir()).sort()).toEqual(["SKILL.md", "scripts"]);
    expect(existsSync(join(ctx.claude, ".cm-staging"))).toBe(false);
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
