import { existsSync } from "node:fs";
import { parseSettings, readText } from "../install/install.target.ts";
import { blockingKeys } from "../policy/policy.managed.ts";
import type { DoctorCheck } from "./doctor.types.ts";

// Reading Claude Code settings files for doctor, and the managed-settings check.

export type Settings = Record<string, unknown>;
export type Loaded = { path: string; settings?: Settings; error?: string };

/** One settings file, parsed; a read or parse failure comes back as `error`. */
export async function load(path: string): Promise<Loaded> {
  try {
    return { path, settings: parseSettings(await readText(path), path) };
  } catch (err) {
    return { path, error: (err as Error).message };
  }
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
