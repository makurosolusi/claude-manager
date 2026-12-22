/** Model-id rules shared by the server, the CLI and the browser bundle. Pure: no node imports. */

/** Characters a pinned model id may contain; also drops `<synthetic>`. */
export const MODEL_ID_RE = /^[\w.\-:[\]]+$/;
/** Longest model id accepted for a tier or pin. */
export const MODEL_ID_MAX = 128;
/** Claude Code aliases and sentinels: a tier must hold a full model ID, or the alias env would point at itself. */
export const ALIAS_VALUES: readonly string[] = ["opus", "sonnet", "haiku", "fable", "best", "opusplan", "default", "inherit"];
/** Tier → model alias; `TIER_ALIAS` in config.store.ts must equal it (test/model.ids.test.ts). */
export const TIER_ALIAS_MAP = { think: "opus", work: "sonnet", basic: "haiku" } as const;
/** Shown after every tier change (CLI, API notice, editor). */
export const TIER_NEW_SESSIONS_NOTE =
  "Applies to new Claude Code sessions; running sessions reload settings and may switch on their next request — restart them to be sure.";
/** Tier value meaning "always the newest model of this tier's family", resolved from the live model catalog. */
export const LATEST_MODEL = "latest";

/** Claude model families that have numbered versions. */
export type ClaudeFamily = "opus" | "sonnet" | "haiku" | "fable";
export interface ClaudeModelVersion { family: ClaudeFamily; major: number; minor: number }
const VERSION_RE = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?$/;

/** Family and version of a full Claude model id (date suffix and `[1m]` ignored); null when it doesn't parse. */
export function modelVersion(id: string): ClaudeModelVersion | null {
  const m = VERSION_RE.exec(id.trim().toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, ""));
  return m ? { family: m[1] as ClaudeFamily, major: Number(m[2]), minor: Number(m[3] ?? 0) } : null;
}

/** Positive when version `a` is newer than `b`. */
export const compareVersions = (a: ClaudeModelVersion, b: ClaudeModelVersion) => a.major - b.major || a.minor - b.minor;
