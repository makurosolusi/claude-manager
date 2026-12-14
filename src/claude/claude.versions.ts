// Which Claude Code versions claude-manager works with. One hard minimum used to turn every older release into a red
// "required" banner, even when nothing in it breaks; this table says which ranges really break (error) and which are only
// older than the oldest release this project was tested on (warning). A warning never blocks work.

/** The oldest Claude Code release claude-manager was tested on (mods, `--plugin-dir`, `turn.step` rewrites; PLAN/14). */
export const CLAUDE_TESTED_FLOOR = "2.1.332";

/** True when dotted version `a` is lower than `b`; missing or non-numeric parts count as 0. */
export function versionBelow(a: string, b: string): boolean {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

export type VersionLevel = "warn" | "error";

/** One row: releases below `below` (on `platforms` only, when set) get `level`, and `why` says what goes wrong. */
export interface VersionRule { below: string; level: VersionLevel; why: string; platforms?: readonly string[] }

/** Checked top to bottom; the first row that matches wins, so the most severe rows come first. */
export const CLAUDE_VERSION_TABLE: readonly VersionRule[] = [
  { below: "2.1.268", level: "error", why: "the plugin commands claude-manager runs are missing" },
  { below: "2.1.295", level: "error", why: "a protection hook that fails to start lets the tool call through", platforms: ["win32"] },
  { below: CLAUDE_TESTED_FLOOR, level: "warn", why: `it is older than the oldest tested release (${CLAUDE_TESTED_FLOOR}), and the claude-manager mod stays off` },
];

/** The rule `version` falls under, or null when it is at or above every row (or unknown). */
export function versionRule(version: string | null, platform: string = process.platform, table: readonly VersionRule[] = CLAUDE_VERSION_TABLE): VersionRule | null {
  if (version === null) return null;
  return table.find((r) => (!r.platforms || r.platforms.includes(platform)) && versionBelow(version, r.below)) ?? null;
}
