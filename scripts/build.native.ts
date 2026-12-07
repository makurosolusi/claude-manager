import { copyFileSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import pkg from "../package.json" with { type: "json" };
import { BotFace } from "../src/web/bots/index.ts";
import { buildBinary } from "./build.ts";
import { describeSigning, notarizeCommand, signingMode, signPlan } from "./native.signing.ts";

// `bun run build:native [--arch arm64|x86_64] [--out <dir>]`: builds dist/native/claude-manager.app (macOS only), a
// window around the dashboard (native/macos/*.swift) with the CLI bundled inside. See docs/native.md.

export const APP_NAME = "claude-manager";
export const BUNDLE_ID = "dev.makurosolusi.claude-manager";
/** The `.agent` file type (SCH/06-agent-file-design.md): exported here, opened by the app (AgentFileOpen.swift). */
export const AGENT_UTI = `${BUNDLE_ID}.agent`;
export const MIN_MACOS = "13.0";
/** The app's own executable; the CLI keeps its name next to it (Contents/MacOS/claude-manager). */
export const APP_EXECUTABLE = "ClaudeManagerApp";
/** The app's Swift files under native/macos (main.swift holds the entry point). */
export const APP_SOURCES = ["main.swift", "AppDelegate.swift", "AppDelegate+Restart.swift", "SetupCLI.swift", "SetupSheet.swift", "WorkspaceBridge.swift", "AppUpdater.swift", "AgentFileOpen.swift"];
/** The helper that swaps in an update after the app quits (AppUpdater.swift), copied to Contents/Resources. */
export const SWAP_SCRIPT = "app.swap.sh";
const ARCHES = { arm64: "bun-darwin-arm64", x86_64: "bun-darwin-x64" } as const;
export type Arch = keyof typeof ARCHES;
const MANAGER_HEAD = "#7544cd"; // the bot kit's --bot-violet, as in src/server/favicon.ts
const ICON_BG = "#f8fafc";
const ICON_FACE_SIZE = 64; // BotFace draws every detail from 30px; below 96 it adds no CSS-only disc

/** `--arch` or the host's architecture. */
export function nativeArch(flag: string | undefined, hostArch: string = process.arch): Arch {
  const arch = flag ?? (hostArch === "x64" ? "x86_64" : hostArch);
  if (!(arch in ARCHES)) throw new Error(`unsupported arch "${arch}"; expected one of: ${Object.keys(ARCHES).join(", ")}`);
  return arch as Arch;
}

/** CFBundleVersion must be dotted numbers: "3.5.0-beta.1" → "3.5.0". */
export function bundleVersion(version: string): string {
  const core = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!core) throw new Error(`package.json version "${version}" is not semver`);
  return core.slice(1).join(".");
}

/** Where a build puts things, under `out` (default dist/native). */
export function nativePaths(out: string, arch: Arch) {
  const app = join(out, `${APP_NAME}.app`);
  return {
    work: join(out, ".build"),
    app,
    macos: join(app, "Contents", "MacOS"),
    resources: join(app, "Contents", "Resources"),
    plist: join(app, "Contents", "Info.plist"),
    zip: join(out, `${APP_NAME}-macos-${arch}.app.zip`),
    dmg: join(out, `${APP_NAME}-macos-${arch}.dmg`),
  };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue };
const plistValue = (v: PlistValue, pad: string): string =>
  typeof v === "string" ? `<string>${esc(v)}</string>`
  : typeof v === "boolean" ? `<${v}/>`
  : Array.isArray(v) ? `<array>\n${v.map((x) => `${pad}  ${plistValue(x, `${pad}  `)}`).join("\n")}\n${pad}</array>`
  : `<dict>\n${Object.entries(v).map(([k, x]) => `${pad}  <key>${esc(k)}</key>\n${pad}  ${plistValue(x, `${pad}  `)}`).join("\n")}\n${pad}</dict>`;

/** Info.plist: version from package.json, macOS 13+, plain http allowed only to the local dashboard. */
export function infoPlist(version: string): string {
  const loopback = { NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: false };
  const dict: PlistValue = {
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: APP_NAME,
    CFBundleExecutable: APP_EXECUTABLE,
    CFBundleIconFile: "AppIcon",
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: APP_NAME,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: bundleVersion(version),
    LSApplicationCategoryType: "public.app-category.developer-tools",
    LSMinimumSystemVersion: MIN_MACOS,
    NSHighResolutionCapable: true,
    NSPrincipalClass: "NSApplication",
    NSSupportsAutomaticGraphicsSwitching: true,
    UTExportedTypeDeclarations: [{
      UTTypeIdentifier: AGENT_UTI,
      UTTypeDescription: "claude-manager agent",
      UTTypeConformsTo: ["public.json", "public.data"],
      UTTypeTagSpecification: { "public.filename-extension": ["agent"], "public.mime-type": ["application/vnd.claude-manager.agent+json"] },
    }],
    CFBundleDocumentTypes: [{ CFBundleTypeName: "claude-manager agent", CFBundleTypeRole: "Viewer", LSHandlerRank: "Owner", LSItemContentTypes: [AGENT_UTI] }],
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true, NSExceptionDomains: { "127.0.0.1": loopback, localhost: loopback } },
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(dict, "")}
</plist>
`;
}

/** The manager bot on a light rounded square, as a standalone SVG (CSS variables resolved to their fallbacks). */
export function iconSvg(): string {
  const face = renderToStaticMarkup(createElement(BotFace, { id: "manager", color: MANAGER_HEAD, size: ICON_FACE_SIZE }))
    .replace(/var\(--[\w-]+,\s*([^)]+)\)/g, "$1")
    .replace(/<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "");
  // macOS icons leave ~10% margin around a rounded square (the 1024 grid's 824 body).
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">`
    + `<rect x="100" y="100" width="824" height="824" rx="185" fill="${ICON_BG}"/>`
    + `<g transform="translate(192 192) scale(10)">${face}</g></svg>`;
}

function run(argv: string[]): void {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${argv[0]} ${argv[1] ?? ""} failed (exit ${p.exitCode}): ${`${p.stdout}\n${p.stderr}`.trim()}`);
}

/**
 * Size for `hdiutil create -size`: twice the folder plus 64 MB. Without it hdiutil guesses the image size and, on a
 * 68 MB app, ran out of room ("Error 28, No space left on device") in about half the runs. The UDZO output stays compressed.
 */
export function dmgSizeMb(dir: string): number {
  let bytes = 0;
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) if (!e.isDirectory()) bytes += lstatSync(join(e.parentPath, e.name)).size;
  return Math.ceil((bytes * 2) / 2 ** 20) + 64;
}

/** Builds the .app, its .zip and .dmg; returns their paths. */
/** `cli` bundles that prebuilt binary (the release's own) instead of compiling one. `debugSnapshot` compiles in the setup-sheet picture hook (CM_SETUP_SNAPSHOT); never for a release. */
export async function buildNativeApp(out = "dist/native", arch: Arch = nativeArch(undefined), opts: { debugSnapshot?: boolean; cli?: string } = {}) {
  if (process.platform !== "darwin") throw new Error("build:native builds a macOS app and needs macOS (swiftc, iconutil, codesign)");
  const p = nativePaths(out, arch);
  for (const path of [p.app, p.work, p.zip, p.dmg]) rmSync(path, { recursive: true, force: true });
  mkdirSync(p.macos, { recursive: true });
  mkdirSync(p.resources, { recursive: true });
  mkdirSync(p.work, { recursive: true });
  const swift = (srcs: string[], exe: string, target: string, defines: string[] = []) =>
    run(["xcrun", "swiftc", "-O", "-target", target, ...defines.flatMap((d) => ["-D", d]), "-o", exe, ...srcs.map((s) => join(import.meta.dir, "..", "native", "macos", s))]);

  if (opts.cli) copyFileSync(opts.cli, join(p.macos, APP_NAME));
  else await buildBinary(join(p.macos, APP_NAME), ARCHES[arch]);
  swift(APP_SOURCES, join(p.macos, APP_EXECUTABLE), `${arch}-apple-macos${MIN_MACOS}`, opts.debugSnapshot ? ["CM_DEBUG_SNAPSHOT"] : []);

  const svg = join(p.work, "icon.svg");
  const iconset = join(p.work, "AppIcon.iconset");
  const renderer = join(p.work, "icon-render");
  await Bun.write(svg, iconSvg());
  swift(["icon.render.swift"], renderer, `${process.arch === "x64" ? "x86_64" : "arm64"}-apple-macos${MIN_MACOS}`);
  run([renderer, svg, iconset]);
  run(["iconutil", "-c", "icns", "-o", join(p.resources, "AppIcon.icns"), iconset]);
  copyFileSync(join(import.meta.dir, "..", "native", "macos", SWAP_SCRIPT), join(p.resources, SWAP_SCRIPT));
  await Bun.write(p.plist, infoPlist(pkg.version));
  run(["plutil", "-lint", p.plist]);

  // Ad hoc unless CM_SIGN_IDENTITY is set (scripts/native.signing.ts); then Developer ID + hardened runtime, and notarized when credentials are set.
  const signing = signingMode();
  console.log(describeSigning(signing));
  const entitlements = join(import.meta.dir, "..", "native", "macos", "entitlements.plist");
  for (const cmd of signPlan(signing, { cli: join(p.macos, APP_NAME), exe: join(p.macos, APP_EXECUTABLE), app: p.app, entitlements })) run(cmd);
  run(["codesign", "--verify", "--strict", "--deep", p.app]);
  if (signing.mode === "developer-id" && signing.notary) {
    // The ticket is stapled to the app, so zip and dmg are made after it: they carry the notarized app and work offline.
    run(["ditto", "-c", "-k", "--keepParent", p.app, p.zip]);
    run(notarizeCommand(signing.notary, p.zip));
    run(["xcrun", "stapler", "staple", p.app]);
    rmSync(p.zip, { force: true });
  }
  run(["ditto", "-c", "-k", "--keepParent", p.app, p.zip]);
  // -verbose: hdiutil is silent on failure otherwise (that is how the ENOSPC above was found); run() prints it on error only.
  run(["hdiutil", "create", "-verbose", "-volname", APP_NAME, "-srcfolder", p.app, "-size", `${dmgSizeMb(p.app)}m`, "-ov", "-format", "UDZO", p.dmg]);
  if (signing.mode === "developer-id") run(["codesign", "--force", "--timestamp", "--sign", signing.identity, p.dmg]);
  rmSync(p.work, { recursive: true, force: true });
  return p;
}

if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  const flag = (name: string) => {
    const at = argv.indexOf(name);
    if (at !== -1 && !argv[at + 1]) throw new Error(`${name} needs a value`);
    return at === -1 ? undefined : argv[at + 1];
  };
  const p = await buildNativeApp(flag("--out"), nativeArch(flag("--arch")), { debugSnapshot: argv.includes("--debug-snapshot"), cli: flag("--cli") });
  console.log(`built ${p.app}\nbuilt ${p.zip}\nbuilt ${p.dmg}`);
}
