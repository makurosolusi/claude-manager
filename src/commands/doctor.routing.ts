import { join } from "node:path";
import { TIER_ENV, TIERS } from "../config/config.store.ts";
import type { InstallRecord } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

const TRUTHY = /^(1|true|yes|on)$/i;

/**
 * Detects conditions that make a role run on a different model than its tier says:
 * forced subagent model, a gateway that may remap models, project agents that shadow ours,
 * and tier aliases that nothing maps to a model ID.
 */
export async function checkRouting(
  installs: InstallRecord[],
  roleNames: string[],
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  if (TRUTHY.test(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE ?? "")) {
    out.push({
      ok: "warn",
      label:
        "CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set: every role's model is ignored. Remove it from your shell profile (or Orca / FleetView env) to restore per-role routing. " +
        fixRun("unset CLAUDE_CODE_SUBAGENT_MODEL_FORCE"),
    });
  }
  if (env.ANTHROPIC_BASE_URL) {
    out.push({
      ok: "warn",
      label:
        "ANTHROPIC_BASE_URL is set: a gateway can serve a different model than the one requested. Look for \"rerouted\" requests (requested vs served model) in the dashboard, or unset it to rule the gateway out. " +
        fixRun("claude-manager dashboard"),
    });
  }
  const owned = new Set(installs.flatMap((r) => Object.keys(r.files)));
  for (const name of roleNames) {
    const path = join(cwd, ".claude", "agents", `${name}.md`);
    if (!owned.has(path) && (await Bun.file(path).exists())) {
      out.push({
        ok: "warn",
        role: name,
        label: `${path} shadows the installed "${name}" role (project scope wins). Remove it, or install into this project. ${fixRun("claude-manager install --scope project")}`,
      });
    }
  }
  for (const rec of installs) {
    const settingsEnv = (parseSettings(await readText(rec.settingsPath), rec.settingsPath).env ?? {}) as Record<string, unknown>;
    const unmapped = TIERS.map((t) => TIER_ENV[t]).filter((k) => !settingsEnv[k] && !env[k]);
    if (unmapped.length) {
      out.push({
        ok: "warn",
        label: `${rec.settingsPath}: ${unmapped.join(", ")} not set, so those aliases resolve to Claude Code defaults. ${fixRun("claude-manager install --force")}`,
      });
    }
  }
  if (!out.length) out.push({ ok: true, label: "model routing: no overrides detected" });
  return out;
}
