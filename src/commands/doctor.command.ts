import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../config/config.store.ts";
import { type InstallRecord, loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { checkHookRuns } from "./doctor.hook.run.ts";
import { unwrapHook } from "../install/hook.command.form.ts";
import { liveBinPath } from "../install/live.binary.ts";
import type { HookGroup } from "../install/settings.hooks.ts";
import { getKey, type Settings } from "../install/settings.merge.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { sha256 } from "../storage/json.file.ts";
import { isCompiledBinary } from "../update/update.service.ts";
import type { Command } from "./command.types.ts";
import { checkBrain } from "./doctor.brain.ts";
import { checkHost } from "./doctor.host.ts";
import { pathHint } from "./doctor.path.ts";
import { checkPolicy } from "./doctor.policy.ts";
import { checkQaBrowsers } from "./doctor.qa.ts";
import { checkRouting } from "./doctor.routing.ts";
import { checkRules } from "./doctor.rules.ts";
import { checkSmart } from "./doctor.smart.ts";
import { type ClaudeVersion, type DoctorCheck, fixRun } from "./doctor.types.ts";

const CLAUDE_VERSION_TIMEOUT_MS = 3000;

/** One `claude --version` per doctor run, shared by every check that needs it; null when claude is not on PATH. */
export function claudeVersionOnce(bin: string | null = Bun.which("claude")): ClaudeVersion {
  let read: Promise<string | null> | undefined;
  return () => (read ??= bin === null ? Promise.resolve(null) : spawnVersion(bin));
}

/** stdout of `<bin> --version`, or "" when it exits non-zero (it ran, but printed no version). */
async function spawnVersion(bin: string): Promise<string> {
  const proc = Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: CLAUDE_VERSION_TIMEOUT_MS });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return code === 0 ? out.trim() : "";
}

export async function checkClaude(version: ClaudeVersion): Promise<DoctorCheck> {
  const out = await version();
  if (out === null) return { ok: false, label: 'claude CLI not found in PATH. Fix: install Claude Code and make sure "claude" is on PATH' };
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

/** The owner-order hook (`hook user-prompt-submit` under UserPromptSubmit, v1.0.0) must be in the install's settings. */
export function checkOrderHook(rec: Pick<InstallRecord, "settingsPath">, settings: Settings): DoctorCheck[] {
  const groups = getKey(settings, "hooks.UserPromptSubmit");
  const hooksOf = (g: unknown) => ((g as Partial<HookGroup>)?.hooks ?? []) as Partial<HookGroup["hooks"][number]>[];
  const present = Array.isArray(groups) && groups.some((g) => hooksOf(g).some((h) => Array.isArray(h?.args) && h.args.includes("user-prompt-submit")));
  if (present) return [];
  return [{ ok: "warn", label: `${rec.settingsPath}: the owner-order hook (UserPromptSubmit) is missing, so orders you type in chat are not recorded. ${fixRun("claude-manager install")}` }];
}

async function checkInstalls(): Promise<DoctorCheck[]> {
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
      const settings = parseSettings(await readText(rec.settingsPath), rec.settingsPath);
      checks.push({ ok: true, label: `${rec.settingsPath} is valid JSON` }, ...checkOrderHook(rec, settings));
    } catch (err) {
      checks.push({ ok: false, label: `${(err as Error).message}. Fix: correct the file, then run "claude-manager doctor"` });
    }
    for (const name of rec.skipped ?? []) {
      checks.push({ ok: "warn", label: `${rec.scope} scope: your own agent ${join(rec.agentsDir, `${name}.md`)} kept; the preset ${name} is not installed and has no policy row, so it runs as unknown. Rename your agent, then ${fixRun("claude-manager install")}` });
    }
    checks.push(...checkLifecycle(rec));
  }
  return checks;
}

function checkProvider(): DoctorCheck {
  const other = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"].filter((k) => process.env[k]);
  return other.length
    ? { ok: "warn", label: `${other.join(", ")} set: tier model IDs must be valid for that provider. ${fixRun("claude-manager tier set <think|work|basic> <model-id>")}` }
    : { ok: true, label: "provider: Anthropic API" };
}

const tag = (c: DoctorCheck) => (c.ok === true ? "ok  " : c.ok === "warn" ? "warn" : "FAIL");

export const doctorCommand: Command = {
  name: "doctor",
  summary: "Check Claude Code, installs, policy, host and settings",
  usage: "Usage: claude-manager doctor\n\nRuns health checks and exits 1 if any check fails. Every warn or FAIL line ends with the command that fixes it.",
  async run() {
    const config = await loadConfig();
    const roles = resolveRoles(config);
    const manifest = await loadManifest();
    const claudeVersion = claudeVersionOnce();
    const sections: [string, DoctorCheck[]][] = [
      ["Claude Code", [await checkClaude(claudeVersion), checkProvider()]],
      ["Install", [{ ok: true, label: `${roles.length} roles enabled` }, ...(await checkInstalls()), ...pathHint()]],
      ["Model routing", await checkRouting(Object.values(manifest.installs), roles.map((r) => r.name))],
      ["Permission policy", [...(await checkPolicy(config, manifest.policy, { claudeVersion, skipped: skippedPresets(manifest) })), ...(await checkHookRuns(manifest.policy))]],
      ["Rules vs matrix", checkRules(config)],
      ["Manager host", await checkHost(config, manifest.policy !== undefined)],
      ["Smart", await checkSmart(config, { runVersion: claudeVersion })],
      ["Brain", checkBrain()],
    ];
    const qa = await checkQaBrowsers();
    if (qa.length) sections.push(["Leftover processes", qa]); // a section only when there is something to say
    sections.forEach(([title, checks], i) => {
      console.log(`${i ? "\n" : ""}${title}`);
      for (const c of checks) console.log(`  ${tag(c)}  ${c.label}`);
    });
    return sections.some(([, checks]) => checks.some((c) => c.ok === false)) ? 1 : 0;
  },
};
