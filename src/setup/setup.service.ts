import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import pkg from "../../package.json" with { type: "json" };
import { CliError } from "../cli.error.ts";
import { installClaudeSetup, goLive } from "../commands/install.command.ts";
import { loadManifest } from "../install/install.manifest.ts";
import { resolveTarget } from "../install/install.target.ts";
import { isOurLink, linkDir, linkLive, linkPath, unlinkLive } from "../install/live.link.ts";
import { liveBinPath, liveInfo, probeVersion, promoteBinary } from "../install/live.binary.ts";
import { isCompiledBinary } from "../update/update.service.ts";
import { addRcLine, dirReachable, hasRcLine, rcFile, removeRcLine } from "./setup.rc.ts";
import { CLAUDE_INSTALL_COMMAND, CLAUDE_INSTALL_PAGE, findClaude, otherInstalls, readState, type SetupState, writeState } from "./setup.state.ts";

export type CliState = "ok" | "missing" | "broken" | "conflict";

export interface SetupStatus {
  version: string;
  /** Running from an app's bundled binary (or one the app installed): the app, not `update`, brings new versions. */
  appManaged: boolean;
  cli: { state: CliState; link: string; onPath: boolean; rcFile: string | null; rcLine: boolean; conflicts: string[] };
  claudeSetup: { state: "ok" | "missing" };
  claude: { found: boolean; path: string | null; installCommand: string; installPage: string };
}

/** Test seams; the defaults are the real shell, PATH and the running binary. */
export interface SetupDeps { binary?: string; pathEnv?: string; shell?: string; findClaude?: () => Promise<string | undefined> }

const binaryOf = (deps: SetupDeps): string | undefined => deps.binary ?? (isCompiledBinary() ? realpathSync(process.execPath) : undefined);

/** A symlink at the link spot whose target is gone (an old install, or a live binary that was deleted). */
function danglingLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink() && !existsSync(path);
  } catch {
    return false; // nothing at the path
  }
}

/** What each of the three things the app sets up looks like right now. Read-only. */
export async function setupStatus(deps: SetupDeps = {}): Promise<SetupStatus> {
  const link = linkPath();
  const conflicts = await otherInstalls(deps.pathEnv);
  const ours = isOurLink(link);
  const spotTaken = (() => {
    try {
      return !!lstatSync(link);
    } catch {
      return false;
    }
  })();
  let state: CliState;
  if (ours) state = existsSync(liveBinPath()) ? "ok" : "broken";
  else if (danglingLink(link)) state = "broken";
  else state = conflicts.length || spotTaken ? "conflict" : "missing";
  const rc = rcFile(deps.shell);
  const manifest = await loadManifest();
  const claudePath = await (deps.findClaude ?? (() => findClaude(deps.shell)))();
  return {
    version: pkg.version,
    appManaged: !!(await readState()) || (binaryOf(deps)?.includes(".app/Contents/MacOS/") ?? false),
    cli: { state, link, onPath: dirReachable(linkDir(), deps.pathEnv ?? process.env.PATH ?? "", rc), rcFile: rc ?? null, rcLine: hasRcLine(rc), conflicts },
    claudeSetup: { state: manifest.installs[resolveTarget("user").settingsPath] && existsSync(liveBinPath()) ? "ok" : "missing" },
    claude: { found: !!claudePath, path: claudePath ?? null, installCommand: CLAUDE_INSTALL_COMMAND, installPage: CLAUDE_INSTALL_PAGE },
  };
}

/** Browsers add a "downloaded from the internet" mark that can make macOS refuse a copied program; ours is cleared. */
function clearQuarantine(path: string): string | undefined {
  if (process.platform !== "darwin") return undefined;
  const p = Bun.spawnSync(["xattr", "-d", "com.apple.quarantine", path], { stdout: "pipe", stderr: "pipe" });
  const err = p.stderr.toString();
  return p.exitCode === 0 || err.includes("No such xattr") ? undefined : `could not clear the download mark on ${path}: ${err.trim()}`;
}

async function saveState(binary: string, patch: Partial<Pick<SetupState, "cli" | "claudeSetup">>): Promise<void> {
  const prior = await readState();
  await writeState({ app: appPathOf(binary), cli: false, claudeSetup: false, ...prior, ...patch, version: pkg.version, at: new Date().toISOString() });
}

/** The .app folder a bundled binary lives in; the binary itself for any other path. */
function appPathOf(binary: string): string {
  const at = binary.indexOf(".app/Contents/MacOS/");
  return at === -1 ? binary : binary.slice(0, at + ".app".length);
}

/** Puts the live binary on PATH: promote, link, and (only when the folder is not reachable) one marked profile line. */
async function setUpCli(binary: string, deps: SetupDeps, replace: boolean): Promise<{ lines: string[]; notes: string[] }> {
  const notes: string[] = [];
  const before = await setupStatus({ ...deps, findClaude: async () => undefined });
  if (before.cli.state === "conflict" && !replace) return { lines: [], notes: [`Another claude-manager is already installed (${before.cli.conflicts.join(", ") || before.cli.link}); left alone`] };
  if (!existsSync(liveBinPath())) await promoteBinary(binary);
  const link = linkPath();
  if (danglingLink(link) && !isOurLink(link)) rmSync(link); // nothing of value behind it
  let lines = await linkLive({ pathEnv: deps.pathEnv });
  const note = clearQuarantine(liveBinPath());
  if (note) notes.push(note);
  const rc = rcFile(deps.shell);
  if (rc && !dirReachable(linkDir(), deps.pathEnv ?? process.env.PATH ?? "", rc) && addRcLine(rc, linkDir())) {
    lines = lines.filter((l) => !l.startsWith("Add to your shell profile")); // we just did
    lines.push(`Added one line to ${rc} so new Terminal windows find claude-manager`);
  }
  return { lines, notes };
}

export interface ApplyOptions { cli: boolean; claudeSetup: boolean; /** The owner chose the app's command over an existing install. */ replace?: boolean }
export interface ApplyResult { ok: boolean; errors: Record<string, string>; notes: string[]; status: SetupStatus }

/** Runs the chosen setup steps; a failed step is reported with its cause and does not stop the other. */
export async function setupApply(opts: ApplyOptions, deps: SetupDeps = {}): Promise<ApplyResult> {
  const binary = binaryOf(deps);
  if (!binary) throw new CliError("setup apply runs from the claude-manager app's own program; this is a source run (no compiled binary)");
  const errors: Record<string, string> = {};
  const notes: string[] = [];
  const attempt = async (step: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      errors[step] = `${step}: ${(err as Error).message}`;
    }
  };
  if (opts.claudeSetup) {
    await attempt("claudeSetup", async () => {
      await installClaudeSetup({ binary, link: false });
      await saveState(binary, { claudeSetup: true });
    });
  }
  if (opts.cli) {
    await attempt("cli", async () => {
      const r = await setUpCli(binary, deps, opts.replace ?? false);
      notes.push(...r.lines, ...r.notes);
      if (!r.notes.some((n) => n.includes("left alone"))) await saveState(binary, { cli: true });
    });
  }
  return { ok: !Object.keys(errors).length, errors, notes, status: await setupStatus(deps) };
}

/** Removes the link and the profile line this module added; the live binary stays, the hooks run it. */
export async function removeCli(deps: SetupDeps = {}): Promise<{ removedLink: boolean; removedRcLine: boolean }> {
  const removedLink = unlinkLive();
  const removedRcLine = removeRcLine(rcFile(deps.shell));
  const state = await readState();
  if (state) await writeState({ ...state, cli: false });
  return { removedLink, removedRcLine };
}

/**
 * Cheap launch-time check (no network, no shell): after an app update it promotes the new binary; a deleted or
 * wrong link is put back. Does nothing until the app set something up, and never replaces another program.
 */
export async function setupRepair(deps: SetupDeps = {}): Promise<{ repaired: string[]; notes: string[] }> {
  const repaired: string[] = [];
  const notes: string[] = [];
  const state = await readState();
  const binary = binaryOf(deps);
  if (!state || !binary) return { repaired, notes };
  const live = await liveInfo();
  const bundled = await probeVersion(binary); // the app's own version: it may be newer than the live copy after an app update
  if (!live || !existsSync(liveBinPath()) || live.version !== bundled) {
    if (state.claudeSetup) await goLive(binary, { link: false });
    else await promoteBinary(binary);
    repaired.push(live ? `updated the command to ${bundled}` : "restored the command");
  }
  const link = linkPath();
  if (state.cli && !isOurLink(link)) {
    let blocked = false;
    try {
      blocked = !danglingLink(link) && !!lstatSync(link);
    } catch {
      blocked = false; // nothing there: free to link
    }
    if (blocked) notes.push(`${link} is another program; left alone`);
    else {
      if (danglingLink(link)) rmSync(link);
      await linkLive({ pathEnv: deps.pathEnv });
      repaired.push("restored the link");
    }
  }
  const stateApp = appPathOf(binary);
  if (stateApp !== state.app || state.version !== bundled) await writeState({ ...state, app: stateApp, version: bundled, at: new Date().toISOString() });
  return { repaired, notes };
}
