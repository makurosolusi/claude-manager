import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { desktopPlist } from "../src/desktop/desktop.install.ts";

// `bun run build:desktop` (macOS only): compiles the Desktop helper (native/desktop/*.swift) into native/desktop/bin, which
// is committed because Linux cannot compile Swift. Contract: docs/plans/desktop-build-t2081.md, section 1.

const ROOT = join(import.meta.dir, "..");
export const DESKTOP_SRC = join(ROOT, "native", "desktop");
export const DESKTOP_BIN = join(DESKTOP_SRC, "bin");
/** Compiled with a `trialMain` that skips the peer check; only the test does that, in a temporary folder. */
export const DESKTOP_TRIAL = join(DESKTOP_SRC, "trial");

const ARCHES = ["arm64", "x86_64"] as const;
const MIN_MACOS = "14.0"; // SCScreenshotManager does not exist on 13
const BUNDLE_ID = "com.makuro.claude-manager.desktop";
const EXECUTABLE = "helper";
/** -lbsm has audit_token_to_pid. No -D here, ever: the shipped helper has one behaviour only. */
export const SWIFT_FLAGS = ["-Osize", "-wmo", "-swift-version", "5", "-module-name", "helper", "-lbsm"];

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries({
  CFBundleDevelopmentRegion: "en", CFBundleDisplayName: "claude-manager", CFBundleExecutable: EXECUTABLE, CFBundleIconFile: "AppIcon", CFBundleIdentifier: BUNDLE_ID,
  CFBundleInfoDictionaryVersion: "6.0", CFBundleName: "claude-manager", CFBundlePackageType: "APPL", CFBundleShortVersionString: "1.0", CFBundleVersion: "1", LSMinimumSystemVersion: MIN_MACOS,
}).map(([key, value]) => `  <key>${key}</key>\n  <string>${value}</string>`).join("\n")}
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;

export const swiftFiles = (dir: string = DESKTOP_SRC): string[] => readdirSync(dir).filter((name) => name.endsWith(".swift")).sort().map((name) => join(dir, name));

/**
 * What the committed files were built from: the first 12 hex digits of a SHA-256 over the sources, the flags, Info.plist
 * and the LaunchAgent, so that a changed LaunchAgent is a new helper and the swap installs it.
 */
export function helperVersion(): string {
  const hash = createHash("sha256");
  for (const path of swiftFiles()) hash.update(`${path.slice(DESKTOP_SRC.length + 1)}\0`).update(readFileSync(path)).update("\0");
  return hash.update(JSON.stringify([ARCHES, MIN_MACOS, SWIFT_FLAGS, PLIST, desktopPlist("", "")])).digest("hex").slice(0, 12);
}

function run(argv: string[]): void {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${argv.slice(0, 2).join(" ")} failed (exit ${p.exitCode}): ${`${p.stdout}\n${p.stderr}`.trim()}`);
}

/** Compiles `sources` for one architecture; the version constant is made here, so it can never be out of step. */
export async function compileHelper(out: string, arch: string, work: string, version: string, sources = swiftFiles(), extra: string[] = []): Promise<void> {
  const constant = join(work, "Version.swift");
  await Bun.write(constant, `let helperVersion = "${version}"\n`);
  run(["xcrun", "swiftc", ...SWIFT_FLAGS, ...extra, "-suppress-warnings", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-o", out, ...sources, constant]);
}

async function icon(work: string, out: string): Promise<void> {
  const { iconSvg } = await import("./build.native.ts");
  const svg = join(work, "icon.svg"), renderer = join(work, "icon-render"), iconset = join(work, "AppIcon.iconset");
  await Bun.write(svg, iconSvg());
  run(["xcrun", "swiftc", "-O", "-o", renderer, join(ROOT, "native", "macos", "icon.render.swift")]);
  run([renderer, svg, iconset]);
  run(["iconutil", "-c", "icns", "-o", out, iconset]);
}

/** Builds every committed file into a new folder first, so a failed build leaves the old ones alone. */
export async function buildDesktop(bin: string = DESKTOP_BIN): Promise<string> {
  if (process.platform !== "darwin") throw new Error("build:desktop compiles Swift and needs macOS (xcrun swiftc, lipo, codesign, iconutil)");
  const work = mkdtempSync(join(tmpdir(), "cm-build-desktop-"));
  try {
    const next = join(work, "bin"), version = helperVersion(), helper = join(next, EXECUTABLE);
    mkdirSync(next);
    for (const arch of ARCHES) {
      await compileHelper(join(work, arch), arch, work, version);
      run(["xcrun", "strip", join(work, arch)]);
    }
    run(["xcrun", "lipo", "-create", ...ARCHES.map((arch) => join(work, arch)), "-output", helper]);
    run(["codesign", "--force", "--sign", "-", "--identifier", BUNDLE_ID, helper]); // ad hoc: each Mac signs its own copy
    await icon(work, join(next, "AppIcon.icns"));
    await Bun.write(join(next, "Info.plist"), PLIST);
    run(["plutil", "-lint", join(next, "Info.plist")]);
    await Bun.write(join(next, "version"), `${version}\n`);
    await Bun.write(join(next, "binary.sha256"), `${createHash("sha256").update(readFileSync(helper)).digest("hex")}\n`);
    mkdirSync(bin, { recursive: true });
    for (const name of readdirSync(next)) {
      rmSync(join(bin, name), { force: true }); // macOS kills a signed program that was overwritten in place
      copyFileSync(join(next, name), join(bin, name));
    }
    return version;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main) console.log(`built the Desktop helper ${await buildDesktop()} in ${DESKTOP_BIN}`);
