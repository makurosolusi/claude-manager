import { join } from "node:path";
import { TIER_ENV, TIERS } from "../config/config.store.ts";
import type { InstallRecord } from "../install/install.manifest.ts";
import { parseSettings, readText } from "../install/install.target.ts";
import { type DoctorCheck, type Fixer, fixRun, tryFix } from "./doctor.types.ts";

/**
 * Detects project agents that shadow ours and tier aliases that nothing maps to a model ID. A forced subagent model or a
 * gateway URL is the owner's own setup: not warned about. `fixTiers` re-applies the install (the same step as
 * `install`) when aliases are unmapped.
 */
export async function checkRouting(
  installs: InstallRecord[],
  roleNames: string[],
  env: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
  fixTiers?: Fixer,
): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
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
      const warn: DoctorCheck = { ok: "warn", label: `${rec.settingsPath}: ${unmapped.join(", ")} not set, so those aliases resolve to Claude Code defaults. ${fixRun("claude-manager install --force")}` };
      out.push(await tryFix(warn, `mapped ${unmapped.join(", ")} in ${rec.settingsPath}`, fixTiers));
    }
  }
  if (!out.length) out.push({ ok: true, label: "model routing: no overrides detected" });
  return out;
}
