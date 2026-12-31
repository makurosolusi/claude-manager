import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { appDir } from "../app.paths.ts";
import { pickManagers, type ManagersSettings } from "./config.managers.ts";
import { sanitizeHidden } from "../projects/projects.hidden.ts";
import { DEFAULT_LOG_DETAIL, isLogDetail, type LogDetail } from "../policy/audit.detail.ts";
import type { PolicyConfig } from "../policy/policy.types.ts";
import { ASK_CHOICES } from "../desktop/desktop.types.ts";
import { writeJson } from "../storage/json.file.ts";
import { latestTierIds } from "../models/models.catalog.ts";
import { isAutoTierValue, TIER_ALIAS, TIERS, type Tier } from "./config.tiers.ts";
import { pickRoleOverrides, type RoleOverrides } from "./config.roles.ts";
import { migrateDefaults } from "./config.migrate.ts";
import { type DivisionsConfig, pickDivisions } from "./config.divisions.ts";
import type { MarketEntry } from "../market/market.types.ts";
import type { NodesSettings } from "../nodes/nodes.config.ts";
import type { TelegramSettings } from "../telegram/telegram.types.ts";

export { DEFAULT_TIER_MODELS, isTier, TIER_ALIAS, TIER_ENV, TIERS, type Tier } from "./config.tiers.ts";

/** Where a hired agent came from; also the market lockfile (one source of truth, written atomically with the config). */
export interface RoleOrigin {
  source: "plugin" | "file" | "market";
  /** "plugin-name:agent", an absolute file path, "market-host/author/slug", or "agent-file:<name>" (source "file", installed from a .agent file). */
  ref: string;
  /** Market: the semver version. Agent file: the file's `exportedAt`. */
  version?: string;
  /** sha256 of the whole upstream file at hire or at the last "keep mine". */
  upstreamSha256: string;
  /** ISO timestamp. */
  hiredAt: string;
  /** Market and agent-file origins: the files of the bundled Agent Skill (bytes in the blob cache by sha); absent = no bundle, so older configs stay valid. */
  files?: { path: string; sha256: string; mode: "0644" | "0755" }[];
}

/** Frontmatter keys carried over verbatim into a hired role's agent file (allowlist: ROLE_EXTRA_KEYS in roles.render.ts). */
export type RoleExtra = Record<string, string | number | string[]>;

export interface CustomRole {
  tier: Tier;
  description: string;
  tools?: string[];
  prompt?: string;
  origin?: RoleOrigin;
  extra?: RoleExtra;
}

export interface Config extends Partial<ManagersSettings> {
  tiers: Record<Tier, string>;
  /** In memory only, never stored: tiers the owner never pinned and the newest id each was filled with. Absent from config.json = auto. */
  tiersAuto?: Partial<Record<Tier, string>>;
  /** Tiers the owner picked a model for himself (`setTierModel`), so even a past default id stays pinned; absent = none, as in older files. */
  tiersPinned?: Tier[];
  /** Per-role override: a tier name or a model alias/ID pinned to that role. */
  roleModels: Record<string, string>;
  customRoles: Record<string, CustomRole>;
  /** Owner edits of role defaults (see config.roles.ts); omitted when empty. */
  roleOverrides?: RoleOverrides;
  disabledRoles: string[];
  /** Divisions (PLAN/plan.hire-divisions.md §3) and Default's stored team; absent = Default only, its team not stored yet (every pool role). */
  divisions?: DivisionsConfig;
  /** Agent markets the owner added (PLAN/plan.market-client.md §2); absent = none. Written by src/market/market.config.ts. */
  markets?: MarketEntry[];
  /** Keep user prompt text in the local DB (false = metadata only). */
  storePromptText: boolean;
  /** Port for `claude-manager dashboard` (overridden by --port). */
  dashboardPort?: number;
  /** Start the dashboard in privacy mode (hides machine details for screenshots); `dashboard --privacy` does the same. */
  dashboardPrivacy?: boolean;
  /** Install new releases by itself when it is safe (docs/configuration.md); a missing key reads as on. */
  autoUpdate?: boolean;
  /** Hover cards may read a looked-up web page (docs/plans/hover-cards.md); a missing key reads as on. */
  linkPreviews?: boolean;
  /** Permission policy (PLAN/08 §2.2); absent = never set up. Validated by policy.service on write. */
  policy?: PolicyConfig;
  /** Normalized absolute project cwds hidden from the dashboard's Projects list (each hides everything under it); sorted, key omitted when empty. */
  hiddenProjects?: string[];
  /** Normalized absolute project cwds kept out of the global brain (device map, recall, summarizer); hidden projects count too (projects.private.ts). Agents may add, only the owner removes. Sorted, key omitted when empty. */
  privateProjects?: string[];
  /** v0.7.0 smart settings (PLAN/15), kept raw; `smartSettings` validates. Absent = all defaults. */
  smart?: Partial<import("./config.smart.ts").SmartSettings>;
  /** The status line the owner chose; absent = never set up. "off" is remembered: setup and update leave it off. */
  statusLine?: { mode: StatusLineMode };
  /** Absolute path of the Claude Code binary the owner chose; absent = found automatically (src/claude/claude.bin.ts). */
  claudePath?: string;
  /** The owner lets an agent session run `market publish` with their saved token; absent = on; only an explicit false is off. Turning it back on needs the owner (policy.owner.ts). */
  marketAgentPublish?: boolean;
  /** How much the policy audit records per call (src/policy/audit.detail.ts); absent = "full". */
  logDetail?: LogDetail;
  /** Node settings (src/nodes/nodes.config.ts), kept raw; `nodesSettings` validates. Absent = defaults. */
  nodes?: Partial<NodesSettings>;
  /** Server of the feedback channel (src/feedback); absent = the default. The device token is sent there, so only the owner sets it. */
  feedbackUrl?: string;
  /** Telegram owner channel (src/telegram/telegram.config.ts), kept raw; `telegramSettings` validates. Owner-only. Absent = defaults. */
  telegram?: Partial<TelegramSettings>;
  /** Manager voice (src/voice/voice.config.ts), kept raw; `voiceSettings` validates. Absent = defaults. */
  voice?: Partial<import("../voice/voice.config.ts").VoiceSettings>;
  /** Speech provider order (src/speech/speech.config.ts), kept raw; `speechSettings` validates. Owner-only. Absent = defaults. */
  speech?: { listen?: unknown; speak?: unknown; auto?: unknown; primary?: unknown; models?: unknown; voices?: unknown; baseUrls?: unknown; customOpen?: unknown; livePreview?: unknown; bargeIn?: unknown; endOnLeave?: unknown; cues?: unknown };
  /** Your own dashboard keys (src/shortcuts/shortcuts.config.ts), kept raw; `shortcutEntries` validates. Absent = defaults. */
  shortcuts?: string[];
  /** The voice shortcuts also work while another app is in front; absent = on. */
  shortcutsOutside?: boolean;
  /** The Desktop feature (src/desktop); absent = off. Only `enableDesktop` turns it on. ask: before what it asks him, absent = risky things only; owner-only. */
  desktop?: { enabled: boolean; ask?: import("../desktop/desktop.types.ts").AskChoice };
  /** Default migrations already run (`key@version`, src/config/config.migrate.ts); a stored old default is unset only the first time. */
  migrations?: string[];
}

export type StatusLineMode = "standard" | "minimal" | "off";
const STATUS_LINE_MODES: readonly unknown[] = ["standard", "minimal", "off"];

/** The effective `logDetail` (absent = "full"). The hook reads config.json itself, with the same rules (`readLogDetail`). */
export const logDetailOf = (config: Config): LogDetail => config.logDetail ?? DEFAULT_LOG_DETAIL;

/** Sessions with 0 requests count as archived in the dashboard and the CLI (was the `archiveEmptySessions` setting; an old key is ignored). */
export const ARCHIVE_EMPTY_SESSIONS = true;

/** The effective `marketAgentPublish` (absent = on). */
export const agentMayPublish = (config: Config): boolean => config.marketAgentPublish !== false;

export const configPath = () => join(appDir(), "config.json");

/** A stored pick is kept; an absent, malformed or unpinned past-default value follows the newest model of the tier's family. */
function tierDefaults(saved: unknown, savedPinned: unknown): Pick<Config, "tiers" | "tiersAuto" | "tiersPinned"> {
  const stored = (saved && typeof saved === "object" ? saved : {}) as Partial<Record<Tier, unknown>>;
  const marked = Array.isArray(savedPinned) ? savedPinned : [];
  const latest = latestTierIds();
  const tiers = {} as Record<Tier, string>;
  const tiersAuto: Partial<Record<Tier, string>> = {};
  const tiersPinned: Tier[] = [];
  for (const t of TIERS) {
    const v = stored[t];
    const pinned = marked.includes(t);
    if (typeof v === "string" && v.trim() && !isAutoTierValue(t, v, pinned)) {
      tiers[t] = v;
      if (pinned) tiersPinned.push(t);
    } else tiers[t] = tiersAuto[t] = latest[TIER_ALIAS[t]];
  }
  return { tiers, ...(Object.keys(tiersAuto).length ? { tiersAuto } : {}), ...(tiersPinned.length ? { tiersPinned } : {}) };
}

/** Anything but `enabled: true` reads as off; his choice of what to be asked is kept also then. */
function desktopOf(saved: Config["desktop"]): Pick<Config, "desktop"> {
  const enabled = saved?.enabled === true;
  const ask = ASK_CHOICES.find((c) => c === saved?.ask);
  return enabled || ask ? { desktop: { enabled, ...(ask ? { ask } : {}) } } : {};
}

function withDefaults(stored: Partial<Config>): Config {
  const saved = migrateDefaults(stored); // a stored old default reads as unset, once (config.migrate.ts)
  const { hidden } = sanitizeHidden(saved.hiddenProjects); // hand-edited entries that are unusable are dropped (GET /api/projects/hidden reports them)
  const { hidden: priv } = sanitizeHidden(saved.privateProjects);
  const divisions = pickDivisions(saved.divisions); // hand-edited values that are malformed throw a "server" CliError
  return {
    ...tierDefaults(saved.tiers, saved.tiersPinned),
    roleModels: saved.roleModels ?? {},
    customRoles: saved.customRoles ?? {},
    ...pickRoleOverrides(saved.roleOverrides),
    disabledRoles: saved.disabledRoles ?? [],
    ...(divisions ? { divisions } : {}),
    ...(Array.isArray(saved.markets) && saved.markets.length ? { markets: saved.markets } : {}), // market.config validates on add; a hand-edit is checked at use
    storePromptText: saved.storePromptText ?? true,
    dashboardPort: saved.dashboardPort,
    ...(typeof saved.dashboardPrivacy === "boolean" ? { dashboardPrivacy: saved.dashboardPrivacy } : {}),
    ...(typeof saved.autoUpdate === "boolean" ? { autoUpdate: saved.autoUpdate } : {}),
    ...(typeof saved.linkPreviews === "boolean" ? { linkPreviews: saved.linkPreviews } : {}),
    ...(saved.policy ? { policy: saved.policy } : {}),
    ...(hidden.length ? { hiddenProjects: hidden } : {}),
    ...(priv.length ? { privateProjects: priv } : {}),
    ...(saved.smart !== undefined ? { smart: saved.smart } : {}), // raw; `smartSettings` validates
    ...(STATUS_LINE_MODES.includes(saved.statusLine?.mode) ? { statusLine: { mode: saved.statusLine!.mode } } : {}),
    ...(typeof saved.claudePath === "string" && isAbsolute(saved.claudePath) ? { claudePath: saved.claudePath } : {}),
    ...(typeof saved.marketAgentPublish === "boolean" ? { marketAgentPublish: saved.marketAgentPublish } : {}),
    ...(isLogDetail(saved.logDetail) ? { logDetail: saved.logDetail } : {}), // a bad hand-edit reads as the default; doctor warns
    ...(saved.nodes !== undefined ? { nodes: saved.nodes } : {}), // raw; `nodesSettings` validates
    ...(typeof saved.feedbackUrl === "string" && saved.feedbackUrl ? { feedbackUrl: saved.feedbackUrl } : {}),
    ...(saved.telegram !== undefined ? { telegram: saved.telegram } : {}), // raw; `telegramSettings` validates
    ...(saved.voice !== undefined ? { voice: saved.voice } : {}), // raw; `voiceSettings` validates
    ...(saved.speech !== undefined ? { speech: saved.speech } : {}), // raw; `speechSettings` validates
    ...(saved.shortcuts !== undefined ? { shortcuts: saved.shortcuts } : {}), // raw; `shortcutEntries` validates
    ...(typeof saved.shortcutsOutside === "boolean" ? { shortcutsOutside: saved.shortcutsOutside } : {}),
    ...desktopOf(saved.desktop),
    ...pickManagers(saved), // raw; `managersSettings` validates
    ...(saved.migrations?.length ? { migrations: saved.migrations } : {}),
  };
}

/** Parses config.json text; a broken file is the server's own state, so it is reason "server" (HTTP 500), not "invalid" (400). */
export function parseConfig(text: string, path: string): Config {
  let saved: Partial<Config>;
  try {
    saved = JSON.parse(text) as Partial<Config>;
  } catch (err) {
    throw new CliError(`config.json is not valid JSON: ${(err as Error).message} (${path})`, 1, "server");
  }
  return withDefaults(saved); // field validators (e.g. roleOverrides) throw their own "server" CliError
}

export async function loadConfig(): Promise<Config> {
  const file = Bun.file(configPath());
  return (await file.exists()) ? parseConfig(await file.text(), configPath()) : withDefaults({});
}

/** Blocking `loadConfig` for the dashboard's per-request meta (the file is tiny); a malformed file throws a CliError. */
export function loadConfigSync(): Config {
  const path = configPath();
  if (!existsSync(path)) return withDefaults({});
  return parseConfig(readFileSync(path, "utf8"), path);
}

/** What goes into config.json: only pinned tiers. An auto tier (its `tiersAuto` value, `latest` or an unpinned past default) is
 *  left out, so it keeps following the newest model; `tiersPinned` keeps only tiers still written. `tiersAuto` is never written.
 *  Idempotent; the effective config is unchanged. */
export function storedConfig(c: Config): Config {
  const tiers: Partial<Record<Tier, string>> = {};
  for (const [t, model] of Object.entries(c.tiers ?? {}) as [Tier, string][]) {
    if (model !== c.tiersAuto?.[t] && !isAutoTierValue(t, model, c.tiersPinned?.includes(t))) tiers[t] = model;
  }
  const tiersPinned = (c.tiersPinned ?? []).filter((t) => tiers[t] !== undefined);
  const { tiers: _all, tiersAuto: _auto, tiersPinned: _pinned, ...rest } = c;
  return { ...rest, ...(Object.keys(tiers).length ? { tiers } : {}), ...(tiersPinned.length ? { tiersPinned } : {}) } as Config;
}

export const saveConfig = (config: Config) => writeJson(configPath(), storedConfig(config));

