import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { APP_EXECUTABLE, APP_SOURCES, BUNDLE_ID, SWAP_SCRIPT, buildNativeApp, bundleVersion, dmgSizeMb, iconSvg, infoPlist, nativeArch, nativePaths } from "../scripts/build.native.ts";

describe("build:native pure parts", () => {
  test("the Swift sources include the Workspace bridge and all exist", () => {
    expect(APP_SOURCES).toContain("WorkspaceBridge.swift");
    expect(APP_SOURCES).toContain("AppDelegate+Restart.swift"); // Restart Engine lives outside AppDelegate.swift (file size)
    expect(APP_SOURCES).toContain("AppUpdater.swift"); // Check for Updates…
    expect(APP_SOURCES).toContain("AgentFileOpen.swift"); // .agent files opened from Finder
    for (const f of [...APP_SOURCES, SWAP_SCRIPT]) expect(existsSync(join("native", "macos", f))).toBe(true);
  });

  test("arch: flag wins, else the host's; x64 maps to x86_64; others are refused", () => {
    expect(nativeArch(undefined, "arm64")).toBe("arm64");
    expect(nativeArch(undefined, "x64")).toBe("x86_64");
    expect(nativeArch("x86_64", "arm64")).toBe("x86_64");
    expect(() => nativeArch("ppc", "arm64")).toThrow('unsupported arch "ppc"');
  });

  test("CFBundleVersion keeps only the numeric core", () => {
    expect(bundleVersion("3.4.1")).toBe("3.4.1");
    expect(bundleVersion("3.5.0-beta.1")).toBe("3.5.0");
    expect(() => bundleVersion("next")).toThrow("not semver");
  });

  test("paths: app, zip and dmg under the out dir, named by arch", () => {
    const p = nativePaths("out", "arm64");
    expect(p.app).toBe(join("out", "claude-manager.app"));
    expect(p.plist).toBe(join("out", "claude-manager.app", "Contents", "Info.plist"));
    expect(p.zip).toBe(join("out", "claude-manager-macos-arm64.app.zip"));
    expect(p.dmg).toBe(join("out", "claude-manager-macos-arm64.dmg"));
  });

  test("Intel paths are named x86_64, which is the name the in-app updater looks for", () => {
    const p = nativePaths("out", "x86_64");
    expect(p.zip).toBe(join("out", "claude-manager-macos-x86_64.app.zip"));
    expect(p.dmg).toBe(join("out", "claude-manager-macos-x86_64.dmg"));
    expect(nativeArch(undefined, "x64")).toBe("x86_64");
  });

  test("the release workflow builds, checks and attaches both arches and says how to pick one", async () => {
    const yml = await Bun.file(".github/workflows/release.yml").text();
    for (const needle of [
      "build_arch arm64 arm64",
      "build_arch x86_64 x64",
      "-p claude-manager-darwin-x64",
      "for arch in arm64 x86_64; do",
      "claude-manager-macos-$arch.app.zip",
      "claude-manager-macos-$arch.dmg",
      "About This Mac",
    ]) expect(yml).toContain(needle);
    expect(yml.match(/gh release upload "\$TAG" \$files/g)?.length).toBe(1); // one upload: the two arches never race on SHA256SUMS
  });

  test("Info.plist carries the version, bundle id, executable, macOS 13 and local-only http", () => {
    const xml = infoPlist("3.5.0-beta.1");
    expect(xml).toStartWith('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(`<key>CFBundleIdentifier</key>\n  <string>${BUNDLE_ID}</string>`);
    expect(xml).toContain(`<key>CFBundleExecutable</key>\n  <string>${APP_EXECUTABLE}</string>`);
    expect(xml).toContain("<key>CFBundleShortVersionString</key>\n  <string>3.5.0-beta.1</string>");
    expect(xml).toContain("<key>CFBundleVersion</key>\n  <string>3.5.0</string>");
    expect(xml).toContain("<key>LSMinimumSystemVersion</key>\n  <string>13.0</string>");
    expect(xml).toContain("<key>NSAllowsLocalNetworking</key>\n    <true/>");
    expect(xml).toContain("<key>127.0.0.1</key>");
    expect(xml).not.toContain("NSAllowsArbitraryLoads");
  });

  test("Info.plist declares the .agent type and the app owns it", () => {
    const xml = infoPlist("3.5.0");
    expect(xml).toContain("<key>UTTypeIdentifier</key>\n      <string>dev.makurosolusi.claude-manager.agent</string>");
    expect(xml).toContain("<string>public.json</string>");
    expect(xml).toContain("<string>public.data</string>");
    expect(xml).toContain("<key>public.filename-extension</key>\n        <array>\n          <string>agent</string>");
    expect(xml).toContain("<string>application/vnd.claude-manager.agent+json</string>");
    expect(xml).toContain("<key>LSHandlerRank</key>\n      <string>Owner</string>");
    expect(xml).toContain("<key>CFBundleTypeRole</key>\n      <string>Viewer</string>");
  });

  test.skipIf(process.platform !== "darwin")("the plist with the .agent type passes plutil -lint", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-plist-"));
    try {
      const f = join(dir, "Info.plist");
      await Bun.write(f, infoPlist("3.5.0"));
      expect(Bun.spawnSync(["plutil", "-lint", f]).exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the app's version is the CLI's: both come from package.json", async () => {
    expect(infoPlist(pkg.version)).toContain(`<key>CFBundleShortVersionString</key>\n  <string>${pkg.version}</string>`);
    expect(Bun.spawnSync([process.execPath, "src/cli.ts", "--version"], { cwd: join(import.meta.dir, "..") }).stdout.toString().trim()).toBe(pkg.version);
    // build.native.ts must feed the plist from package.json, not from a literal
    expect(await Bun.file(join(import.meta.dir, "..", "scripts", "build.native.ts")).text()).toContain("infoPlist(pkg.version)");
  });

  test("dmg size is 2x the folder plus 64 MB, so hdiutil never has to guess", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-dmgsize-"));
    try {
      writeFileSync(join(dir, "a"), Buffer.alloc(3 * 2 ** 20));
      expect(dmgSizeMb(dir)).toBe(6 + 64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("icon SVG is standalone: no CSS variables, one root svg", () => {
    const svg = iconSvg();
    expect(svg).toStartWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"');
    expect(svg).not.toContain("var(");
    expect(svg.match(/<svg/g)).toHaveLength(1);
    expect(svg).toContain("#7544cd");
  });
});

// Opt-in: compiles the real app with swiftc (macOS only, ~20 s). NATIVE_BUILD_TEST=1 bun test test/build.native.test.ts
describe.skipIf(process.env.NATIVE_BUILD_TEST !== "1" || process.platform !== "darwin")("build:native on this Mac", () => {
  test("builds a signed .app with the CLI inside, plus zip and dmg", async () => {
    const out = mkdtempSync(join(tmpdir(), "cm-native-"));
    try {
      const p = await buildNativeApp(out);
      for (const f of [join(p.macos, APP_EXECUTABLE), join(p.macos, "claude-manager"), join(p.resources, "AppIcon.icns"), join(p.resources, SWAP_SCRIPT), p.zip, p.dmg]) expect(existsSync(f)).toBe(true);
      expect(Bun.spawnSync(["codesign", "--verify", "--strict", p.app]).exitCode).toBe(0);
      expect(Bun.spawnSync([join(p.macos, "claude-manager"), "-v"]).stdout.toString().trim()).toBe(pkg.version);
      expect(Bun.spawnSync(["plutil", "-extract", "CFBundleShortVersionString", "raw", p.plist]).stdout.toString().trim()).toBe(pkg.version);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 180_000);
});
