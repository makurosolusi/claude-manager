import { hidden } from "../machine/process.group.ts";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { type Config, configPath } from "../config/config.store.ts";
import { DEFAULT_LOG_DETAIL, isLogDetail, LOG_DETAILS } from "../policy/audit.detail.ts";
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
import { checkManaged, load, type Settings } from "./doctor.policy.settings.ts";
import { checkSleep } from "./doctor.sleep.ts";
import { type ClaudeVersion, type DoctorCheck, fixRun, tryFix } from "./doctor.types.ts";

type Hook = { command?: string; args?: string[] };

const APPLY_FIX = fixRun("claude-manager install");
const GIT_CHECK_TIMEOUT_MS = 2000;
const LOCAL_SETTINGS = "settings.local.json";

const isOurHook = (h: Hook) => h?.args?.slice(-2).join(" ") === "hook pre-tool-use";
const hooksOf = (g: unknown) => ((g as { hooks?: Hook[] })?.hooks ?? []).filter(Boolean);

/** Why an existing `bin` can't run as a program, or undefined: Windows has no exec bit and runs a program by its `.exe` name. */
export function runnableProblem(bin: string, platform: string = process.platform): string | undefined {
  if (platform === "win32") return /\.exe$/i.test(bin) ? undefined : "is not a .exe";
  return statSync(bin).mode & 0o111 ? undefined : "is not executable";
}

function checkHook(rec: PolicyRecord, settings: Settings): DoctorCheck {
  const groups = (getKey(settings, "hooks.PreToolUse") as unknown[] | undefined) ?? [];
  const exact = rec.hook ? groups.find((g) => Bun.deepEquals(g, rec.hook!.group)) : undefined;
  const found = exact ?? groups.find((g) => hooksOf(g).some(isOurHook));
  const fix = APPLY_FIX;
  if (!found) return { ok: false, label: `policy hook missing from ${rec.settingsPath}: nothing is recorded or asked. ${fix}` };
  if (rec.hook && !exact) return { ok: false, label: `policy hook in ${rec.settingsPath} was edited (command, args or matcher changed). ${fix}` };
  const written = hooksOf(found).find(isOurHook)!;
  const hook = unwrapHook(written);
  const bin = hook.command ?? "";
  const src = hook.args?.find((a) => /\.[cm]?[jt]s$/.test(a));
  const missing = [bin, ...(src ? [src] : [])].find((p) => !existsSync(p));
  if (missing) return { ok: false, label: `policy hook points at ${missing}, which no longer exists (binary moved?). ${fix}` };
  const notRunnable = runnableProblem(bin);
  if (notRunnable) return { ok: false, label: `policy hook binary ${bin} ${notRunnable}. ${fix}` };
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
  const lockGroups = groups.filter((g) => hooksOf(g).some((h) => Array.isArray(h?.args) && h.args.join(" ").endsWith("hook message-lock")));
  if (!lockGroups.length) {
    return { ok: false, label: `message-turn lock hook missing from ${rec.settingsPath}: tools the policy matcher doesn't see (Workflow, Skill, ToolSearch, EnterWorktree) would run unlocked during a message turn. ${fix}` };
  }
  const live = liveHookCheck(bin);
  if (live.ok !== true || !isPlainHook(written)) return live;
  return { ok: "warn", label: `policy hook runs without its environment guard, so a project's BUN_BE_BUN or BUN_OPTIONS can switch it off. ${fixRun("claude-manager install")}` };
}

async function checkSnapshot(rec: PolicyRecord, config: Config, skipped: string[]): Promise<DoctorCheck> {
  const fix = APPLY_FIX;
  const raw = await readText(rec.compiledPath);
  if (raw === undefined) return { ok: false, label: `policy snapshot ${rec.compiledPath} is missing: the hook cannot decide anything. ${fix}` };
  try {
    const snap = parseSnapshot(raw);
    const binary = (await liveInfo())?.version ?? pkg.version;
    if (snap.compiledBy !== binary) return { ok: false, label: `policy compiled by ${snap.compiledBy}, binary is ${binary}: ${fix}` };
    if (snap.configSha !== sha256(JSON.stringify(config.policy ?? null)) || !Bun.deepEquals(snap.matrix, matrixOf(effectivePolicy(config, skipped)))) {
      return { ok: false, label: `policy snapshot is stale: config.json changed since it was compiled. ${fix}` };
    }
    return { ok: true, label: "policy snapshot is current" };
  } catch (err) {
    return { ok: false, label: `policy snapshot ${rec.compiledPath} is invalid (${(err as Error).message}). ${fix}` };
  }
}

/**
 * Project scope writes absolute paths to `<repo>/.claude/settings.local.json`; it must stay out of git.
 * `git check-ignore -q`: 0 = ignored, 1 = not ignored, other = can't tell (not a repo, git broken).
 */
export async function checkLocalIgnored(settingsPath: string, fix: boolean): Promise<DoctorCheck[]> {
  if (basename(settingsPath) !== LOCAL_SETTINGS) return [];
  const repo = dirname(dirname(settingsPath));
  let code: number;
  try {
    const proc = Bun.spawn(["git", "-C", repo, "check-ignore", "-q", settingsPath], { env: process.env, stdout: "ignore", stderr: "ignore", timeout: GIT_CHECK_TIMEOUT_MS, ...hidden() });
    code = await proc.exited;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`doctor: git check-ignore ${settingsPath}: ${(err as Error).message}`, { cause: err });
    return [{ ok: true, label: `git not found: skipped the gitignore check for ${settingsPath}` }];
  }
  if (code === 0) return [{ ok: true, label: `${settingsPath} is gitignored` }];
  if (code === 1) {
    const ignore = join(repo, ".gitignore");
    const entry = `.claude/${LOCAL_SETTINGS}`;
    const warn: DoctorCheck = { ok: "warn", label: `${settingsPath} is not gitignored: it holds this machine's hook path. ${fixRun(`echo ${entry} >> ${ignore}`)}` };
    // The one line the old fix command appended; a missing final newline is added first so the entry stands alone.
    const append = () => {
      const old = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
      appendFileSync(ignore, `${old && !old.endsWith("\n") ? "\n" : ""}${entry}\n`);
    };
    return [await tryFix(warn, `added ${entry} to ${ignore}`, fix ? append : undefined)];
  }
  return [{ ok: true, label: `git check-ignore could not decide (exit ${code}): skipped the gitignore check for ${settingsPath}` }];
}

/** A warn when config.json holds a `logDetail` no reader takes (both the hook and the page then use the default); else nothing. */
export async function checkLogDetail(path = configPath()): Promise<DoctorCheck[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  let raw: unknown;
  try {
    raw = (JSON.parse(await file.text()) as { logDetail?: unknown }).logDetail;
  } catch {
    return []; // a broken config.json fails doctor's config load first, with its own message
  }
  if (raw === undefined || isLogDetail(raw)) return [];
  return [{ ok: "warn", label: `logDetail ${JSON.stringify(raw)} in config.json is not ${LOG_DETAILS.join(", ")}: recording as "${DEFAULT_LOG_DETAIL}". ${fixRun("claude-manager config set logDetail full")}` }];
}

/**
 * Policy checks for doctor, the API status and `sleep on`; without an applied policy it is exactly one line. Takes the
 * manifest, so every caller compares the snapshot with the same rows `applyPolicy` compiled (skipped presets left out).
 */
export async function checkPolicy(
  config: Config,
  manifest: Pick<Manifest, "installs" | "policy">,
  opts: { cwd?: string; managed?: string[]; now?: Date; claudeVersion?: ClaudeVersion; fix?: boolean } = {},
): Promise<DoctorCheck[]> {
  const rec = manifest.policy;
  if (!rec) return [{ ok: true, label: "protection is not set up" }];
  const own = await load(rec.settingsPath);
  const out: DoctorCheck[] = own.settings
    ? [checkHook(rec, own.settings)]
    : [{ ok: false, label: `${own.error}. Fix: correct the file, then run "claude-manager install"` }];
  out.push(...(await liveVersionCheck()));
  const snap = await checkSnapshot(rec, config, skippedPresets(manifest));
  out.push(snap);
  out.push(...(await checkLocalIgnored(rec.settingsPath, opts.fix === true)));
  out.push(...(await checkManaged(opts.managed ?? managedSettingsPaths())));
  out.push(...(await checkSleep(config, { ...opts, rec })));
  return out;
}
