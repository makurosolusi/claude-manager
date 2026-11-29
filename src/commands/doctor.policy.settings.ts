import { existsSync } from "node:fs";
import { parseSettings, readText } from "../install/install.target.ts";
import { getKey } from "../install/settings.merge.ts";
import { blockingKeys } from "../policy/policy.managed.ts";
import type { Capability, PolicyMatrix } from "../policy/policy.types.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

// Doctor policy checks on the Claude Code settings files around the policy: permission modes, deny rules, managed settings.

export type Settings = Record<string, unknown>;
export type Loaded = { path: string; settings?: Settings; error?: string };

/** Bare or full-wildcard deny on these tools blocks the capabilities (§7; `Tool(path)` rules are ignored). */
const TOOL_CAPS: Record<string, Capability[]> = {
  Read: ["read"], Grep: ["read"], Glob: ["read"], Edit: ["edit"], Write: ["edit"], NotebookEdit: ["edit"],
  Bash: ["test", "shell", "git"], WebFetch: ["web"], WebSearch: ["web"], Agent: ["agents"],
};

/** One settings file, parsed; a read or parse failure comes back as `error`. */
export async function load(path: string): Promise<Loaded> {
  try {
    return { path, settings: parseSettings(await readText(path), path) };
  } catch (err) {
    return { path, error: (err as Error).message };
  }
}

/** `permissions.defaultMode` values that change how the policy applies. */
export function checkModes(files: Loaded[]): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  for (const { path, settings } of files) {
    const mode = settings && getKey(settings, "permissions.defaultMode");
    if (mode === "bypassPermissions") {
      out.push({ ok: "warn", label: `${path} sets defaultMode bypassPermissions: owner-only ask rules (push, publish) may be skipped. Fix: remove it from ${path}, or set it to acceptEdits` });
    } else if (mode === "acceptEdits" || mode === "auto") {
      out.push({ ok: true, label: `${path} sets defaultMode ${mode}: subagent permissionMode is ignored, the policy hook still applies` });
    }
  }
  return out;
}

/** Policy allow cells that a settings deny rule cancels. */
// ponytail: bare and full-wildcard deny rules only; scoped rules like Edit(src/**) are not compared
export function checkConflicts(files: Loaded[], matrix: PolicyMatrix): DoctorCheck[] {
  const out: DoctorCheck[] = [];
  for (const { path, settings } of files) {
    const deny = ((settings && getKey(settings, "permissions.deny")) as unknown[] | undefined) ?? [];
    for (const rule of deny) {
      const tool = typeof rule === "string" ? /^([A-Za-z]+)(\(\*{1,2}\))?$/.exec(rule)?.[1] : undefined;
      const caps = tool ? TOOL_CAPS[tool] : undefined;
      if (!tool || !caps) continue;
      const hits = Object.entries(matrix).flatMap(([row, cells]) => caps.filter((c) => cells[c] === "allow").map((c) => [row, c] as const));
      if (!hits.length) continue;
      const [row, cap] = hits[0]!;
      out.push({
        ok: "warn",
        label: `${hits.map(([r, c]) => `${r}.${c}`).join(", ")} allow has no effect: ${path} denies ${tool}. Remove that deny rule, or reset the cell. ${fixRun(`claude-manager policy set ${row} ${cap} default`)}`,
      });
    }
  }
  return out;
}

/** Managed (admin) settings files that exist and may override the hook or rules. */
export async function checkManaged(paths: string[]): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const { settings, error } = await load(path);
    const blocks = settings ? blockingKeys(settings) : [];
    out.push(blocks.length
      ? { ok: false, label: `managed settings ${path} set ${blocks.join(", ")}: the policy hook or rules may be overridden. Fix: ask your admin to allow user hooks` }
      : { ok: "warn", label: `managed settings ${path} exist${error ? ` (unreadable: ${error})` : ""} and may override the policy. Fix: check with your admin` });
  }
  return out;
}
