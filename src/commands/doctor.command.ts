import { hidden } from "../machine/process.group.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { withConfigLock } from "../config/config.apply.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { liveApi } from "../control/control.call.ts";
import { defaultDesktopDeps, installedHelperVersion } from "../desktop/desktop.install.ts";
import type { DesktopStatus } from "../desktop/desktop.types.ts";
import { type InstallRecord, loadManifest } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { checkHookRuns } from "./doctor.hook.run.ts";
import { unwrapHook } from "../install/hook.command.form.ts";
import { liveBinPath } from "../install/live.binary.ts";
import type { HookGroup } from "../install/settings.hooks.ts";
import { reapplyAll } from "../install/install.service.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { sha256 } from "../storage/json.file.ts";
import { isCompiledBinary } from "../update/update.service.ts";
import type { Command } from "./command.types.ts";
import { checkAuth } from "./doctor.auth.ts";
import { checkConnectionSessions } from "./doctor.connection.ts";
import { checkBrain } from "./doctor.brain.ts";
import { checkBrowser } from "./doctor.browser.ts";
import { checkServer } from "./doctor.machine.ts";
import { checkHost } from "./doctor.host.ts";
import { checkPrivacy } from "./doctor.privacy.ts";
import { checkFeedback } from "../feedback/feedback.doctor.ts";
import { pathHint, sshPathCheck } from "./doctor.path.ts";
import { checkSignature } from "./doctor.sign.ts";
import { checkLogDetail, checkPolicy } from "./doctor.policy.ts";
import { checkQaBrowsers, stopQaBrowsers } from "./doctor.qa.ts";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { checkRouting } from "./doctor.routing.ts";
import { secretsSection } from "./doctor.secrets.ts";
import { checkPs } from "./doctor.proc.ts";
import { checkSounds } from "./doctor.sounds.ts";
import { checkSmart } from "./doctor.smart.ts";
import { type ClaudeVersion, type DoctorCheck, type Fixer, fixRun, tryFix } from "./doctor.types.ts";
import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

/** Same budget as the host's read (claude.update.ts): a cold `--version` can take seconds. */
const CLAUDE_VERSION_TIMEOUT_MS = 15_000;
const foundClaude = (): string | null => {
  const r = resolveClaudeBin();
  return r.found ? r.path : null;
};

/** One `claude --version` per doctor run, shared by every check that needs it; null when claude is not found. */
export function claudeVersionOnce(bin: string | null = foundClaude()): ClaudeVersion {
  let read: Promise<string | null> | undefined;
  return () => (read ??= bin === null ? Promise.resolve(null) : spawnVersion(bin));
}

/** stdout of `<bin> --version`, or "" when it exits non-zero (it ran, but printed no version). */
async function spawnVersion(bin: string): Promise<string> {
  const proc = Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: CLAUDE_VERSION_TIMEOUT_MS, ...hidden() });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return code === 0 ? out.trim() : "";
}

export async function checkClaude(version: ClaudeVersion): Promise<DoctorCheck> {
  const out = await version();
  if (out === null) return { ok: false, label: 'claude CLI not found (config claudePath, CLAUDE_MANAGER_CLAUDE_BIN, PATH, ~/.local/bin). Fix: install Claude Code, or run "claude-manager config set claudePath <path>"' };
  if (!out) return { ok: false, label: `claude --version failed. ${fixRun("claude update")}` };
  return { ok: true, label: `claude ${out}` };
}

/**
 * The brain lifecycle groups an install recorded must run the live binary. One written before the first promotion runs
 * the downloaded file instead, and a terminal manager then fires every lifecycle hook twice (settings + term.hooks.ts).
 */
export function checkLifecycle(rec: InstallRecord, live: string = liveBinPath()): DoctorCheck[] {
  if (!existsSync(live)) return [];
  const commands = new Set((rec.hooks ?? []).flatMap((h) => ((h.group as Partial<HookGroup>)?.hooks ?? []).map((x) => x && unwrapHook(x).command)));
  const stray = [...commands].filter((c): c is string => typeof c === "string" && isCompiledBinary(c) && c !== live);
  if (!stray.length) return [];
  return [{
    ok: "warn",
    label: `${rec.settingsPath}: lifecycle hooks run ${stray.join(", ")}, not the live binary ${live}, so terminal managers run them twice. ${fixRun("claude-manager install")}`,
  }];
}

/** Re-renders every recorded install (what `install` does): the live binary for the hooks, the tier aliases in settings. Never forced, so files the owner edited stay. */
export const reinstall = (live?: string): Fixer => async () => {
  await withConfigLock(async () => void (await reapplyAll(await loadConfig(), live)));
};

export async function checkInstalls(repair?: (live?: string) => Fixer): Promise<DoctorCheck[]> {
  const installs = Object.values((await loadManifest()).installs);
  if (!installs.length) return [{ ok: "warn", label: `not installed yet. ${fixRun("claude-manager install")}` }];
  const checks: DoctorCheck[] = [];
  for (const rec of installs) {
    let missing = 0;
    let edited = 0;
    for (const [path, file] of Object.entries(rec.files)) {
      const text = await readText(path);
      if (text === undefined) missing++;
      else if (sha256(text) !== file.sha256) edited++;
    }
    const total = Object.keys(rec.files).length;
    const healthy = missing === 0 && edited === 0;
    const fix = fixRun(`claude-manager install${edited ? " --force" : ""}`);
    checks.push({ ok: healthy || "warn", label: `${rec.scope} scope: ${total} roles${healthy ? "" : ` (${missing} missing, ${edited} edited). ${fix}`}` });
    try {
      parseSettings(await readText(rec.settingsPath), rec.settingsPath);
      checks.push({ ok: true, label: `${rec.settingsPath} is valid JSON` });
    } catch (err) {
      checks.push({ ok: false, label: `${(err as Error).message}. Fix: correct the file, then run "claude-manager doctor"` });
    }
    for (const name of rec.skipped ?? []) {
      checks.push({ ok: "warn", label: `${rec.scope} scope: your own agent ${join(rec.agentsDir, `${name}.md`)} kept; the preset ${name} is not installed and has no policy row, so it runs as unknown. Rename your agent, then ${fixRun("claude-manager install")}` });
    }
    for (const warn of checkLifecycle(rec)) {
      checks.push(await tryFix(warn, `pointed the lifecycle hooks in ${rec.settingsPath} at the live binary`, repair?.(liveBinPath())));
    }
  }
  return checks;
}

function checkProvider(): DoctorCheck {
  const other = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].filter((k) => process.env[k]);
  return other.length
    ? { ok: true, label: `provider: ${other.join(", ")} set (tier model IDs must be valid for it)` } // the owner's choice: info, not a warning
    : { ok: true, label: "provider: Anthropic API" };
}

/** The running dashboard's view of Desktop: only it may talk to the helper. */
const desktopStatus = async (): Promise<DesktopStatus> => {
  const { status, body } = await liveApi()("GET", "/api/desktop");
  if (status !== 200) throw new Error(`the dashboard answered ${status}`);
  return body as DesktopStatus;
};
const bundledHelperVersion = async () => (await Bun.file(join(defaultDesktopDeps().bundle, "version")).text()).trim();

/** One line, only when Desktop is on. */
export async function checkDesktop(
  config: Config,
  read: () => Promise<DesktopStatus> = desktopStatus,
  installed: () => string | null = installedHelperVersion,
  bundled: () => Promise<string> = bundledHelperVersion,
): Promise<DoctorCheck[]> {
  if (config.desktop?.enabled !== true) return [];
  const version = installed();
  const again = `Fix: turn ${DESKTOP_NAME} off and on again on the dashboard's ${DESKTOP_NAME} page`;
  if (!version) return [{ ok: false, label: `${DESKTOP_NAME}: on, but the helper app is missing. ${again}` }];
  try {
    const want = await bundled();
    const old: DoctorCheck[] = want === version ? [] : [{ ok: true, label: `${DESKTOP_NAME}: An older helper is still running; it is replaced by itself as soon as no question is open.` }];
    const { grants } = await read();
    const yes = (b: boolean) => (b ? "yes" : "no");
    const all = grants.ax && grants.screen;
    return [...old, { ok: all || "warn", label: `${DESKTOP_NAME}: on, helper ${version}, Accessibility ${yes(grants.ax)}, Screen Recording ${yes(grants.screen)}${all ? "" : ". Fix: open the dashboard's ${DESKTOP_NAME} page and follow the permission steps"}` }];
  } catch (err) {
    return [{ ok: "warn", label: `${DESKTOP_NAME}: on, helper ${version}, permissions unknown (${(err as Error).message}). ${fixRun("claude-manager service restart")}` }];
  }
}

const tag = (c: DoctorCheck) => (c.ok === true ? "ok  " : c.ok === "warn" ? "warn" : "FAIL");

export const doctorCommand: Command = {
  name: "doctor",
  summary: "Check Claude Code, installs, policy, host and settings",
  usage: "Usage: claude-manager doctor [--privacy]\n\n--privacy (macOS) asks the host to list ~/Documents, ~/Desktop and ~/Downloads, which can raise the macOS permission prompt; without it doctor only reports what the host already knows.\n\nRuns health checks and exits 1 if any check fails. Fixes what claude-manager owns itself (reported as fixed); every other warn or FAIL line ends with the command that fixes it.",
  async run(args) {
    const config = await loadConfig();
    const roles = resolveRoles(config);
    const manifest = await loadManifest();
    const claudeVersion = claudeVersionOnce();
    const sections: [string, DoctorCheck[]][] = [
      ["Claude Code", [await checkClaude(claudeVersion), checkProvider(), await checkAuth(), checkConnectionSessions()]],
      ["Install", [{ ok: true, label: `${roles.length} roles enabled` }, ...(await checkInstalls(reinstall)), ...pathHint(), ...sshPathCheck(), ...(await checkSignature())]],
      ["Model routing", await checkRouting(Object.values(manifest.installs), roles.map((r) => r.name), process.env, process.cwd(), reinstall())],
      ["Protection", [...(await checkPolicy(config, manifest, { claudeVersion, fix: true })), ...(await checkHookRuns(manifest.policy)), ...(await checkLogDetail())]],
      ["Manager host", [...(await checkHost(config, true)), ...(await checkPrivacy({ probe: args.includes("--privacy") })),...(await checkFeedback())]],
      await secretsSection(),
      ["Smart", await checkSmart(config, { runVersion: claudeVersion })],
      ["Brain", checkBrain()],
      ["Browser", await checkBrowser()],
    ];
    const server = checkServer();
    if (server.length) sections.push(["Server", server]); // Linux only
    const noPs = checkPs();
    if (noPs.length) sections.push(["System", noPs]);
    const desktop = await checkDesktop(config);
    if (desktop.length) sections.push([DESKTOP_NAME, desktop]);
    const sounds = await checkSounds();
    if (sounds.length) sections.push(["Sounds", sounds]);
    const qa = await checkQaBrowsers(undefined, undefined, (pids) => stopQaBrowsers(pids));
    if (qa.length) sections.push(["Leftover processes", qa]); // a section only when there is something to say
    sections.forEach(([title, checks], i) => {
      console.log(`${i ? "\n" : ""}${title}`);
      for (const c of checks) console.log(`  ${tag(c)}  ${c.label}`);
    });
    return sections.some(([, checks]) => checks.some((c) => c.ok === false)) ? 1 : 0;
  },
};
