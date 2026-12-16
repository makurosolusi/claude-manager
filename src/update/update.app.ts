import { lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { basename, join, resolve, sep } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { probeVersion } from "../install/live.binary.ts";
import { assertAwake } from "../policy/policy.service.ts";
import { assetUrl, compareVersions, downloadVerified, fetchLatestRelease, releaseVersion, type ReleaseSource } from "./update.service.ts";
import { GITHUB_API, GITHUB_DOWNLOAD, RELEASE_REPO } from "./update.config.ts";

// The macOS app's own updater: `setup update-check` and `setup update-stage` (src/setup/setup.command.ts). The app
// shows the dialog and swaps the bundle (native/macos/AppUpdater.swift, native/macos/app.swap.sh). docs/native.md.

const APP_ARCHES: Record<string, string> = { arm64: "arm64", x64: "x86_64" };
const BUNDLE_SEGMENT = ".app/Contents/MacOS/";
const CLI_IN_BUNDLE = join("Contents", "MacOS", "claude-manager");

/** Release asset of the app for this Mac, as .github/workflows/release.yml names it. */
export const appAssetName = (arch: string = process.arch) => `claude-manager-macos-${APP_ARCHES[arch] ?? arch}.app.zip`;

/** Where staged downloads and the previous app's backup live; emptied at every stage. */
export const stagingDir = () => join(appDir(), "app-update");

/** The .app folder the running program is in, or undefined when it is not inside one. */
export function runningApp(execPath: string = process.execPath): string | undefined {
  const self = realPath(execPath);
  const at = self.indexOf(BUNDLE_SEGMENT);
  return at === -1 ? undefined : self.slice(0, at + ".app".length);
}

const source = (): ReleaseSource => ({ repo: RELEASE_REPO, api: GITHUB_API, download: GITHUB_DOWNLOAD });

export interface AppUpdateCheck { current: string; tag: string; latest: string; newer: boolean; notes: string; asset: { name: string; url: string; size: number | null } }

/** Asks the latest release whether a newer app exists; reads only. A prerelease or odd tag is "no update". */
export async function checkAppUpdate(src: ReleaseSource = source(), current: string = pkg.version, arch: string = process.arch): Promise<AppUpdateCheck> {
  const rel = await fetchLatestRelease(src);
  const name = appAssetName(arch);
  const latest = releaseVersion(rel.tag);
  return {
    current,
    tag: rel.tag,
    latest: latest ?? rel.tag,
    newer: latest !== undefined && compareVersions(latest, current) > 0,
    notes: rel.body,
    asset: { name, url: assetUrl(rel.tag, name, src), size: rel.sizes[name] ?? null },
  };
}

function run(argv: string[]): { code: number; out: string; err: string } {
  const p = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  return { code: p.exitCode, out: p.stdout.toString().trim(), err: p.stderr.toString().trim() };
}

/** One string key of an app's Info.plist. */
export function plistValue(app: string, key: string): string {
  const r = run(["plutil", "-extract", key, "raw", "-o", "-", join(app, "Contents", "Info.plist")]);
  if (r.code !== 0) throw new CliError(`could not read ${key} from ${app}: ${r.err || `plutil exited ${r.code}`}`);
  return r.out;
}

/** The Team ID an app is signed with; null when ad hoc or unsigned. */
export function teamId(app: string): string | null {
  const r = run(["codesign", "-dv", "--verbose=2", app]); // codesign prints the details on stderr
  const m = /^TeamIdentifier=(.+)$/m.exec(r.err);
  return m && m[1] !== "not set" ? m[1]! : null;
}

const TEAM_ID_RE = /^[A-Z0-9]{10}$/;

/**
 * The codesign check for a staged app. A Team-signed running app takes only an app signed by the same team (Developer ID
 * requirement); an ad hoc one takes any valid signature, trusting the release's sha256 over https, as `update` does.
 */
export function verifyArgs(staged: string, team: string | null): string[] {
  if (team !== null && !TEAM_ID_RE.test(team)) throw new CliError(`unexpected Team ID "${team}" on the running app; nothing was changed`);
  const requirement = team ? [`-R=anchor apple generic and certificate leaf[subject.OU] = "${team}"`] : [];
  return ["codesign", "--verify", "--deep", "--strict", ...requirement, staged];
}

/** Refuses a staged app that is not a real folder, or that holds a symlink pointing outside itself. */
export function assertSelfContained(app: string): void {
  const st = lstatSync(app);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new CliError(`the downloaded ${basename(app)} is not a folder; nothing was changed`);
  const root = resolve(app);
  // Walked by hand: a recursive readdir follows symlinked folders, which is what this check must not do.
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) walk(path);
      else if (e.isSymbolicLink()) {
        const to = resolve(dir, readlinkSync(path));
        if (to !== root && !to.startsWith(root + sep)) throw new CliError(`the downloaded app links ${path} to ${to}, outside the app; nothing was changed`);
      }
    }
  };
  walk(root);
}

/** Checks that `staged` is the same app as `current`, at `version`, validly signed, and its CLI starts. */
export async function verifyStagedApp(staged: string, current: string, version: string): Promise<void> {
  assertSelfContained(staged);
  const id = plistValue(current, "CFBundleIdentifier");
  const newId = plistValue(staged, "CFBundleIdentifier");
  if (newId !== id) throw new CliError(`the downloaded app is ${newId}, not ${id}; nothing was changed`);
  const newVersion = plistValue(staged, "CFBundleShortVersionString");
  if (newVersion !== version) throw new CliError(`the downloaded app reports version ${newVersion}, not ${version}; nothing was changed`);
  const team = teamId(current);
  const sig = run(verifyArgs(staged, team));
  if (sig.code !== 0) throw new CliError(`the downloaded app's signature is not valid${team ? ` for team ${team}` : ""}: ${sig.err}; nothing was changed`);
  let cli: string;
  try {
    cli = await probeVersion(join(staged, CLI_IN_BUNDLE));
  } catch (err) {
    throw new CliError(`the downloaded app's claude-manager does not start: ${(err as Error).message}; nothing was changed`);
  }
  if (cli !== version) throw new CliError(`the downloaded app's claude-manager reports ${cli}, not ${version}; nothing was changed`);
}

/**
 * Downloads the newer app next to the data folder, verifies the zip's sha256, unzips it with ditto and verifies the
 * bundle against `current` (the running app). Returns the staged .app; the app moves it into place itself.
 */
export async function stageAppUpdate(current: string, src: ReleaseSource = source(), version: string = pkg.version, arch: string = process.arch): Promise<{ version: string; staged: string }> {
  // Installing restarts the host at the next launch, which would suspend the managers the owner left working.
  assertAwake(await loadConfig());
  const check = await checkAppUpdate(src, version, arch);
  if (!check.newer) throw new CliError(`claude-manager ${check.latest} is not newer than ${version}; nothing to install`);
  if (check.asset.size === null) throw new CliError(`release ${check.latest} has no ${check.asset.name}: no build for this Mac yet`);
  const dir = join(stagingDir(), check.latest); // parsed x.y.z (releaseVersion), never the raw tag
  rmSync(stagingDir(), { recursive: true, force: true }); // an earlier stage, or the backup of an earlier install
  mkdirSync(dir, { recursive: true });
  try {
    const zip = join(dir, check.asset.name);
    await downloadVerified(check.tag, check.asset.name, zip, src);
    const out = join(dir, "unzipped");
    const unzip = run(["ditto", "-x", "-k", zip, out]);
    if (unzip.code !== 0) throw new CliError(`could not unzip ${check.asset.name}: ${unzip.err}; nothing was changed`);
    rmSync(zip, { force: true });
    const apps = readdirSync(out).filter((f) => f.endsWith(".app"));
    if (apps.length !== 1) throw new CliError(`${check.asset.name} holds ${apps.length} apps, expected 1; nothing was changed`);
    const staged = join(out, apps[0]!);
    await verifyStagedApp(staged, current, check.latest);
    return { version: check.latest, staged };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}
