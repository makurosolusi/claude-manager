import type { PolicyRecord } from "../install/install.manifest.ts";
import { HOOK_ARGS } from "../policy/policy.hook.ts";
import { MAX_PATH_CHARS } from "../policy/policy.bash.limits.ts";
import { load } from "./doctor.policy.settings.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

// Runs the installed PreToolUse hook once, as Claude Code would. A hook that fails to start exits non-zero or prints
// nothing, and Claude Code then goes on without it: the policy is off and nothing says so. Only `doctor` runs this
// (not the dashboard's policy checks): each run is one audited call of session `doctor-check`.

const RUN_TIMEOUT_MS = 10_000;
const FIX = fixRun("claude-manager install");
/** Nothing is read: a path over the limit is denied before any cell is looked at, whatever the matrix says. */
const INPUT = JSON.stringify({ hook_event_name: "PreToolUse", session_id: "doctor-check", permission_mode: "default", tool_name: "Read", tool_input: { file_path: `/${"a".repeat(MAX_PATH_CHARS)}` } });

type Hook = { command?: unknown; args?: unknown };
const isPolicyHook = (h: Hook): h is { command: string; args: string[] } =>
  typeof h?.command === "string" && Array.isArray(h.args) && h.args.slice(-HOOK_ARGS.length).join(" ") === HOOK_ARGS.join(" ");

/** Every installed PreToolUse policy command in the settings file, as written. */
function commands(settings: unknown): { command: string; args: string[] }[] {
  const groups = (settings as { hooks?: { PreToolUse?: unknown } } | undefined)?.hooks?.PreToolUse;
  return Array.isArray(groups) ? groups.flatMap((g) => ((g as { hooks?: Hook[] } | null)?.hooks ?? []).filter(isPolicyHook)) : [];
}

/** Null when the command answers the probe with a deny, else what it did instead. */
async function problem(h: { command: string; args: string[] }, timeoutMs: number): Promise<string | null> {
  try {
    const proc = Bun.spawn([h.command, ...h.args], { stdin: new Blob([INPUT]), stdout: "pipe", stderr: "pipe", env: process.env, timeout: timeoutMs });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    if (proc.signalCode) return `was stopped by ${proc.signalCode}`;
    if (code !== 0) return `exits ${code}`;
    return (JSON.parse(out) as { hookSpecificOutput?: { permissionDecision?: unknown } } | null)?.hookSpecificOutput?.permissionDecision === "deny" ? null : "gives no decision";
  } catch (err) {
    if (err instanceof SyntaxError) return "gives no decision";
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
    if (p) return [{ ok: false, label: `the installed policy hook ${p}, so the policy is OFF: agents' calls run on Claude Code's own rules. ${FIX}` }];
  }
  return [{ ok: true, label: "the installed policy hook runs and decides" }];
}
