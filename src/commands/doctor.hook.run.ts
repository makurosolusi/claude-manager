import { hidden } from "../machine/process.group.ts";
import type { PolicyRecord } from "../install/install.manifest.ts";
import { HOOK_ARGS } from "../policy/policy.hook.ts";
import { load } from "./doctor.policy.settings.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

// Runs the installed PreToolUse hook once, as Claude Code would. A hook that fails to start exits non-zero or prints
// nothing, and Claude Code then goes on without it: the policy is off and nothing says so. Only `doctor` runs this
// (not the dashboard's policy checks): each run is one audited call of session `doctor-check`.

const RUN_TIMEOUT_MS = 10_000;
const FIX = fixRun("claude-manager install");
/** A tool with no cell: nothing is decided or recorded. */
const INPUT = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "doctor-check", permission_mode: "default", tool_name: "TodoWrite", tool_input: {} });

type Hook = { command?: unknown; args?: unknown };
const isPolicyHook = (h: Hook): h is { command: string; args: string[] } =>
  typeof h?.command === "string" && Array.isArray(h.args) && h.args.slice(-HOOK_ARGS.length).join(" ") === HOOK_ARGS.join(" ");

/** Every installed PreToolUse policy command in the settings file, as written. */
function commands(settings: unknown): { command: string; args: string[] }[] {
  const groups = (settings as { hooks?: { PreToolUse?: unknown } } | undefined)?.hooks?.PreToolUse;
  return Array.isArray(groups) ? groups.flatMap((g) => ((g as { hooks?: Hook[] } | null)?.hooks ?? []).filter(isPolicyHook)) : [];
}

/** Null when the command runs cleanly, else what it did instead. */
async function problem(h: { command: string; args: string[] }, timeoutMs: number): Promise<string | null> {
  try {
    const proc = Bun.spawn([h.command, ...h.args], { stdin: new Blob([INPUT]), stdout: "pipe", stderr: "pipe", env: process.env, timeout: timeoutMs, ...hidden() });
    const code = await proc.exited;
    if (proc.signalCode) return `was stopped by ${proc.signalCode}`;
    return code === 0 ? null : `exits ${code}`;
  } catch (err) {
    return `can't be started (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
}

/** One line for the applied policy: its hook decides, or FAIL because calls run without it. Empty without a policy or a hook to run. */
export async function checkHookRuns(rec: Pick<PolicyRecord, "settingsPath"> | undefined, timeoutMs = RUN_TIMEOUT_MS): Promise<DoctorCheck[]> {
  if (!rec) return [];
  const found = commands((await load(rec.settingsPath)).settings); // a missing hook or a broken file has its own FAIL
  if (!found.length) return [];
  for (const h of found) {
    const p = await problem(h, timeoutMs);
    if (p) return [{ ok: false, label: `the installed policy hook ${p}, so nothing is recorded or asked: agents' calls run on Claude Code's own rules. ${FIX}` }];
  }
  return [{ ok: true, label: "the installed policy hook runs" }];
}
