import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { PROFILE_NAME_RE, profilesDir } from "../browser/browser.paths.ts";
import { machineNames } from "../nodes/nodes.context.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { agentCli } from "../policy/policy.cli.command.ts";
import { clockOf } from "../policy/policy.sleep.ts";
import { FEATURES, UNKNOWN_STATE, type FeatureState } from "./features.registry.ts";

// The feature map: one line per feature, from the registry, with what is true on this machine now (Telegram linked,
// machines registered, browser profiles). It goes into every manager's first context (the protected tail of SessionStart
// and the host's first turn). Probes are light reads (no network, no host socket), each fails on its own to "unknown",
// and the answer is cached, so the whole block stays well under FEATURE_PROBE_BUDGET_MS.

/** The map text never grows past this (about 260 words), counted with the bare `claude-manager` name; the test measures both limits. */
export const FEATURE_MAP_MAX_CHARS = 2000;
/** Probes are reused this long inside one process (the host builds a first turn per manager). */
export const FEATURE_STATE_TTL_MS = 30_000;
/** What the probes together must stay under (asserted in test/features.map.test.ts). */
export const FEATURE_PROBE_BUDGET_MS = 150;
const HEADER = "claude-manager's features (owner's words → command). Use these, never ssh, git remotes or your own browser tools.";
const FOOTER = "More: `claude-manager guide \"kirim telegram\"` (any owner words).";

/** `read()`, or null with one stderr line when it fails: a probe never breaks session start. */
function probe<T>(what: string, read: () => T): T | null {
  try {
    return read();
  } catch (err) {
    process.stderr.write(`claude-manager: feature map: ${what} unknown (${(err as Error).message})\n`);
    return null;
  }
}

/** `telegram.enabled` from config.json (on unless the owner switched it off); read directly, the config store is not in the hook's graph. */
function telegramEnabled(): boolean {
  const path = join(appDir(), "config.json");
  if (!existsSync(path)) return true;
  return (JSON.parse(readFileSync(path, "utf8")) as { telegram?: { enabled?: unknown } }).telegram?.enabled !== false;
}

/** Linked = paired to the owner's Telegram (one row of the channel's database, read-only; bun:sqlite loads here, on demand) and switched on. */
function telegramState(): FeatureState["telegram"] {
  if (!telegramEnabled()) return "not linked";
  const path = join(appDir(), "telegram", "telegram.db"); // the path of telegram.db.ts, kept free of its bun:sqlite import for the hook
  if (!existsSync(path)) return "not linked";
  const { Database } = process.getBuiltinModule(["bun", "sqlite"].join(":")) as typeof import("bun:sqlite");
  const db = new Database(path, { readonly: true });
  try {
    return db.query("SELECT 1 FROM tg_state WHERE key = 'ownerUserId'").get() ? "linked" : "not linked";
  } finally {
    db.close();
  }
}

/** "asleep until HH:MM" while a sleep window is open, else "awake"; read from config.json directly (the hook's graph has no config store). */
function sleepState(now: number): string {
  const path = join(appDir(), "config.json");
  const until = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { policy?: { sleep?: { until?: unknown } } }).policy?.sleep?.until : undefined;
  return typeof until === "string" && Date.parse(until) > now ? `asleep until ${clockOf(until)}` : "awake";
}

/** Browser profile names (folders of the profiles directory; dot folders such as the clones are not profiles). */
const profileNames = (): string[] => (existsSync(profilesDir()) ? readdirSync(profilesDir()).filter((n) => PROFILE_NAME_RE.test(n)).sort() : []);

let cached: { at: number; state: FeatureState } | null = null;

/** What is true on this machine now; cached for FEATURE_STATE_TTL_MS. Never throws. */
export function featureState(now = Date.now()): FeatureState {
  if (cached && now - cached.at < FEATURE_STATE_TTL_MS) return cached.state;
  const role = probe("role", readRole) ? "node" : "laptop";
  const state: FeatureState = {
    role,
    telegram: probe("telegram", telegramState) ?? "unknown",
    machines: role === "node" ? [] : probe("machines", machineNames),
    profiles: probe("profiles", profileNames),
    sleep: probe("sleep", () => sleepState(now)),
  };
  cached = { at: now, state };
  return state;
}

/** Drops the cached state (tests only). */
export const resetFeatureState = (): void => { cached = null; };

/** The map for `s`, cut to FEATURE_MAP_MAX_CHARS at a line end, then written in the CLI name agents run here. The cut is
 * made on the bare `claude-manager` text: the installed binary's path (when it is not on PATH) is longer and differs per
 * machine, and counting it dropped the last features from the map on exactly the machines that need the path. */
export function renderFeatureMap(s: FeatureState): string {
  const lines = FEATURES.map((f) => `- ${f.line(s)}`);
  const text = [HEADER, ...lines, FOOTER].join("\n");
  const cut = text.length <= FEATURE_MAP_MAX_CHARS ? text : text.slice(0, text.lastIndexOf("\n", FEATURE_MAP_MAX_CHARS));
  return cut.replaceAll("claude-manager ", `${agentCli()} `);
}

/** The map for this machine, for a manager's first context. A failure gives the static map and one stderr line. */
export function featureMapBlock(): string {
  try {
    return renderFeatureMap(featureState());
  } catch (err) {
    process.stderr.write(`claude-manager: feature map: using the static map (${(err as Error).message})\n`);
    return renderFeatureMap(UNKNOWN_STATE);
  }
}
