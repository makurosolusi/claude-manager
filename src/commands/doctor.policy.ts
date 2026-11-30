import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { claudeDir } from "../app.paths.ts";
import type { Config } from "../config/config.store.ts";
import { type Manifest, type PolicyRecord, skippedPresets } from "../install/install.manifest.ts";
import { isPlainHook, unwrapHook } from "../install/hook.command.form.ts";
import { liveHookCheck, liveInfo, liveVersionCheck } from "../install/live.binary.ts";
import { readText } from "../install/install.target.ts";
import { getKey } from "../install/settings.merge.ts";
import { effectivePolicy, matrixOf } from "../policy/policy.effective.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { managedSettingsPaths } from "../policy/policy.managed.ts";
import { sha256 } from "../storage/json.file.ts";
import { DEV_POLICY_ENV, devHookAllowed, HOOK_MATCHER } from "../policy/policy.hook.ts";
import type { PolicyConfig, PolicyMatrix } from "../policy/policy.types.ts";
import { checkConflicts, checkManaged, checkModes, load, type Settings } from "./doctor.policy.settings.ts";
import { checkSleep } from "./doctor.sleep.ts";
import { type ClaudeVersion, type DoctorCheck, fixRun } from "./doctor.types.ts";

type Hook = { command?: string; args?: string[] };

const APPLY_FIX = fixRun("claude-manager policy apply balanced");
const GIT_CHECK_TIMEOUT_MS = 2000;
const LOCAL_SETTINGS = "settings.local.json";

const isOurHook = (h: Hook) => h?.args?.slice(-2).join(" ") === "hook pre-tool-use";
const hooksOf = (g: unknown) => ((g as { hooks?: Hook[] })?.hooks ?? []).filter(Boolean);

function checkHook(rec: PolicyRecord, settings: Settings): DoctorCheck {
  const groups = (getKey(settings, "hooks.PreToolUse") as unknown[] | undefined) ?? [];
  const exact = rec.hook ? groups.find((g) => Bun.deepEquals(g, rec.hook!.group)) : undefined;
  const found = exact ?? groups.find((g) => hooksOf(g).some(isOurHook));
  const fix = APPLY_FIX;
  if (!found) return { ok: false, label: `policy hook missing from ${rec.settingsPath}: agents will prompt for every tool. ${fix}` };
  if (rec.hook && !exact) return { ok: false, label: `policy hook in ${rec.settingsPath} was edited (command, args or matcher changed). ${fix}` };
  const written = hooksOf(found).find(isOurHook)!;
  const hook = unwrapHook(written);
  const bin = hook.command ?? "";
  const src = hook.args?.find((a) => /\.[cm]?[jt]s$/.test(a));
  const missing = [bin, ...(src ? [src] : [])].find((p) => !existsSync(p));
  if (missing) return { ok: false, label: `policy hook points at ${missing}, which no longer exists (binary moved?). ${fix}` };
  if (!(statSync(bin).mode & 0o111)) return { ok: false, label: `policy hook binary ${bin} is not executable. ${fix}` };
  if (src || /^bun(?:\.exe)?$/i.test(basename(bin))) {
    const label = "policy hook runs from a source checkout; agents can change its decisions. Re-apply it from the installed binary";
    // FAIL unless this process has the dev opt-in (the developer chose it; the dashboard would otherwise always show drift).
    return devHookAllowed()
      ? { ok: "warn", label: `${label} (dev opt-in ${DEV_POLICY_ENV} is set). ${fix}` }
      : { ok: false, label: `${label}. ${fix}` };
  }
  const matcher = (found as { matcher?: unknown }).matcher;
  if (matcher !== HOOK_MATCHER) {
    return { ok: false, label: `policy hook matcher in ${rec.settingsPath} is out of date (some tools, e.g. Read, skip the policy). ${fix}` };
  }
  const live = liveHookCheck(bin);
  if (live.ok !== true || !isPlainHook(written)) return live;
  return { ok: "warn", label: `policy hook runs without its environment guard, so a project's BUN_BE_BUN or BUN_OPTIONS can switch it off. ${fixRun("claude-manager install")}` };
}

async function checkSnapshot(rec: PolicyRecord, config: Config, skipped: string[]): Promise<{ check: DoctorCheck; matrix?: PolicyMatrix }> {
  const fix = APPLY_FIX;
  const raw = await readText(rec.compiledPath);
  if (raw === undefined) return { check: { ok: false, label: `policy snapshot ${rec.compiledPath} is missing: the hook cannot decide anything. ${fix}` } };
  try {
    const snap = parseSnapshot(raw);
    const current = matrixOf(effectivePolicy(config as Config & { policy?: PolicyConfig }, skipped));
    const binary = (await liveInfo())?.version ?? pkg.version;
    if (snap.compiledBy !== binary) {
      return { check: { ok: false, label: `policy compiled by ${snap.compiledBy}, binary is ${binary}: ${fixRun("claude-manager install")}` }, matrix: current };
    }
    if (snap.configSha !== sha256(JSON.stringify(config.policy ?? null))) {
      return { check: { ok: false, label: `policy snapshot is stale: config.json changed since it was compiled. ${fix}` }, matrix: current };
    }
    if (!Bun.deepEquals(snap.matrix, current)) {
      return { check: { ok: false, label: `policy snapshot is stale: config.json changed since it was compiled. ${fix}` }, matrix: current };
    }
    return { check: { ok: true, label: "policy snapshot is current" }, matrix: current };
  } catch (err) {
    return { check: { ok: false, label: `policy snapshot ${rec.compiledPath} is invalid (${(err as Error).message}). ${fix}` } };
  }
}

function checkEntries(rec: PolicyRecord, settings: Settings): DoctorCheck[] {
  const gone = rec.entries.filter((e) => !((getKey(settings, e.list) as unknown[] | undefined) ?? []).includes(e.value));
  if (!gone.length) return [];
  return [{ ok: "warn", label: `${gone.length} policy rule(s) were removed from ${rec.settingsPath} by hand (e.g. ${gone[0]!.list} ${gone[0]!.value}). ${APPLY_FIX}` }];
}

/**
 * Project scope writes absolute paths to `<repo>/.claude/settings.local.json`; it must stay out of git.
 * `git check-ignore -q`: 0 = ignored, 1 = not ignored, other = can't tell (not a repo, git broken).
 */
async function checkLocalIgnored(settingsPath: string): Promise<DoctorCheck[]> {
  if (basename(settingsPath) !== LOCAL_SETTINGS) return [];
  const repo = dirname(dirname(settingsPath));
  let code: number;
  try {
    const proc = Bun.spawn(["git", "-C", repo, "check-ignore", "-q", settingsPath], { env: process.env, stdout: "ignore", stderr: "ignore", timeout: GIT_CHECK_TIMEOUT_MS });
    code = await proc.exited;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`doctor: git check-ignore ${settingsPath}: ${(err as Error).message}`, { cause: err });
    return [{ ok: true, label: `git not found: skipped the gitignore check for ${settingsPath}` }];
  }
  if (code === 0) return [{ ok: true, label: `${settingsPath} is gitignored` }];
  if (code === 1) {
    const ignore = join(repo, ".gitignore");
    return [{ ok: "warn", label: `${settingsPath} is not gitignored: it holds this machine's hook path. ${fixRun(`echo .claude/${LOCAL_SETTINGS} >> ${ignore}`)}` }];
  }
  return [{ ok: true, label: `git check-ignore could not decide (exit ${code}): skipped the gitignore check for ${settingsPath}` }];
}

/**
 * Policy checks for doctor, the API status and `sleep on`; without an applied policy it is exactly one line. Takes the
 * manifest, so every caller compares the snapshot with the same rows `applyPolicy` compiled (skipped presets left out).
 */
export async function checkPolicy(
  config: Config,
  manifest: Pick<Manifest, "installs" | "policy">,
  opts: { cwd?: string; managed?: string[]; now?: Date; claudeVersion?: ClaudeVersion } = {},
): Promise<DoctorCheck[]> {
  const rec = manifest.policy;
  if (!rec) return [{ ok: "warn", label: `no permission policy: agents will prompt you for every tool. ${APPLY_FIX}` }];
  const cwd = opts.cwd ?? process.cwd();
  const paths = [...new Set([rec.settingsPath, join(claudeDir(), "settings.json"), join(cwd, ".claude", "settings.json"), join(cwd, ".claude", "settings.local.json")])];
  const files = await Promise.all(paths.map(load));
  const own = files[0]!;
  const out: DoctorCheck[] = own.settings
    ? [checkHook(rec, own.settings), ...checkEntries(rec, own.settings)]
    : [{ ok: false, label: `${own.error}. Fix: correct the file, then run "claude-manager policy apply balanced"` }];
  out.push(...(await liveVersionCheck()));
  const snap = await checkSnapshot(rec, config, skippedPresets(manifest));
  out.push(snap.check, ...checkModes(files), ...(snap.matrix ? checkConflicts(files, snap.matrix) : []));
  out.push(...(await checkLocalIgnored(rec.settingsPath)));
  out.push(...(await checkManaged(opts.managed ?? managedSettingsPaths())));
  out.push(...(await checkSleep(config, { ...opts, rec })));
  return out;
}
