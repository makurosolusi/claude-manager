import { mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileHelper, DESKTOP_SRC, DESKTOP_TRIAL, swiftFiles } from "./build.desktop.ts";

// Compiles the test window of the sweep (native/desktop/sweep/*.swift) into a folder of the caller; it is never shipped.
// What it is for: docs/plans/desktop-root-cause-t2081.md, section "The sweep".

const APP = "Sweep Test";
const BUNDLE_ID = "test.sweep.window";
const MIN_MACOS = "14.0";

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${Object.entries({
  CFBundleDevelopmentRegion: "en", CFBundleDisplayName: APP, CFBundleExecutable: APP, CFBundleIdentifier: BUNDLE_ID, CFBundleInfoDictionaryVersion: "6.0",
  CFBundleName: APP, CFBundlePackageType: "APPL", CFBundleShortVersionString: "1.0", CFBundleVersion: "1",
  LSApplicationCategoryType: "public.app-category.developer-tools", // without a category the rules ask the owner before a file or a drag between windows
  LSMinimumSystemVersion: MIN_MACOS, NSPrincipalClass: "NSApplication",
}).map(([key, value]) => `  <key>${key}</key>\n  <string>${value}</string>`).join("\n")}
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;

async function run(argv: string[]): Promise<void> {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  if (code !== 0) throw new Error(`${argv.slice(0, 2).join(" ")} failed (exit ${code}): ${`${out}\n${err}`.trim()}`);
}

/** Builds the program that says what an Open or Save window tells (native/desktop/trial/PanelLook.swift), from the helper's own sources. It works on GitHub's Macs only. */
export async function buildLook(dir: string): Promise<string> {
  const work = resolve(dir, "look"), exe = join(work, "panel-look");
  mkdirSync(work, { recursive: true });
  const own = ["Clock.swift", "PanelLook.swift"].map((name) => join(DESKTOP_TRIAL, name));
  await compileHelper(exe, process.arch === "arm64" ? "arm64" : "x86_64", work, "look", [...swiftFiles(), ...own], ["-Onone", "-D", "CM_TRIAL", "-D", "CM_LOOK"]);
  return exe;
}

/** Builds "Sweep Test.app" anew in `dir` and returns the absolute path of its executable. */
export async function buildSweep(dir: string): Promise<string> {
  if (process.platform !== "darwin") throw new Error("the sweep's test window needs macOS (xcrun swiftc, codesign)");
  const app = resolve(dir, `${APP}.app`), exe = join(app, "Contents", "MacOS", APP);
  rmSync(app, { recursive: true, force: true }); // macOS kills a signed program that was overwritten in place
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  await Bun.write(join(app, "Contents", "Info.plist"), PLIST);
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  await run(["xcrun", "swiftc", "-Onone", "-wmo", "-swift-version", "5", "-warnings-as-errors", "-module-name", "sweep", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-o", exe, ...swiftFiles(join(DESKTOP_SRC, "sweep"))]);
  await run(["codesign", "--force", "--sign", "-", app]);
  return exe;
}
