import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { claudeDir } from "../app.paths.ts";
import { statusRows } from "../commands/workers.status.ts";
import { smartSettings } from "../config/config.smart.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { budgetStatePath } from "../host/host.budget.ts";
import { HOST_SESSION_ENV } from "../host/host.owned.ts";
import { loadState, readPid } from "../host/host.state.ts";
import { loadManifest, skippedPresets } from "../install/install.manifest.ts";
import { liveInfo } from "../install/live.binary.ts";
import { SESSION_ID_RE } from "../policy/policy.agents.ts";
import { delegationOf } from "../policy/policy.delegation.ts";
import { effectivePolicy } from "../policy/policy.effective.ts";
import { nodePolicyFs } from "../policy/policy.eval.paths.ts";
import { activeOrder } from "../policy/policy.orders.ts";
import { MANAGER_BY_PREFIX, readOverlays } from "../policy/policy.overlays.ts";
import type { PolicyRow } from "../policy/policy.types.ts";
import { resolveRoles } from "../roles/roles.registry.ts";
import { pidAlive } from "../storage/file.lock.owner.ts";
import { absoluteCli, cliName } from "./guide.cli.ts";

// Live facts for the guide. Reads small files only: no network, no host call, no database, no writes; never file contents,
// free text (grant reasons, prompts) or secrets. A part that can't be read becomes a problem line, the rest still shows.

export interface RowFacts { row: string; asks: string[]; blocked: string[]; allowed: string[] }
export interface GuideState {
  cli: string;
  absoluteCli: string;
  project: string;
  who: { role: "host-manager" | "manager" | "owner"; started: string; agent?: string; session?: string };
  workers: { id: string; type: string; state: string; idleMin: number }[];
  agents: { name: string; tier: string; about: string }[];
  otherAgents: string[];
  /** `goesTo`: who a worker's Ask goes to. */
  protection: { mode: string; on: boolean; goesTo: "manager" | "owner"; self?: RowFacts; rows: RowFacts[]; delegate: { caps: string[]; maxTtlMin: number }; order: string[] };
  sleep: { on: boolean; until?: string; scope?: string };
  budget: { on: boolean; dailyUsd: number; weeklyUsd?: number; level?: string; spentTodayUsd?: number };
  host: { running: boolean; managers: number };
  versions: { cli: string; live?: string; hookRules?: string };
  grants: { id: string; row: string; cap: string; until: string; by: string }[];
  problems: string[];
}

type Env = Record<string, string | undefined>;
const WORKERS_MAX = 12;
const idOf = (v: string | undefined) => (v && SESSION_ID_RE.test(v) ? v : undefined);
const firstSentence = (s: string) => (/^.*?[.;](?=\s|$)/.exec(s)?.[0] ?? s).replace(/[.;]$/, "").slice(0, 110);

/** Nearest folder up from `cwd` holding `.git`, else `cwd`. */
export function projectRoot(cwd: string): string {
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return cwd;
  }
}

const facts = (r: PolicyRow): RowFacts => {
  const pick = (d: string) => Object.entries(r.cells).filter(([, c]) => c.decision === d).map(([cap]) => cap);
  return { row: r.row, asks: pick("ask"), blocked: pick("deny"), allowed: pick("allow") };
};

/** Names of agent files claude-manager didn't write (the names only). */
function agentFiles(dir: string, mine: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => f.slice(0, -3)).filter((n) => !mine.includes(n));
}

type HasMode = { protect?: string; preset?: string; enabled?: boolean; workersAskManager?: boolean; mainUsesAgentRow?: boolean };

function protectionOf(config: Config, agent: string | undefined, skipped: string[], order: string[]): GuideState["protection"] {
  const policy = config.policy;
  const p = (policy ?? {}) as HasMode;
  const on = !!policy?.enabled;
  const rows = on ? effectivePolicy(config, skipped) : [];
  const own = rows.find((r) => p.mainUsesAgentRow !== false && r.row === agent) ?? rows.find((r) => r.row === "main");
  const mode = !on ? "off" : (p.protect ?? `on (preset ${p.preset})`);
  const goesTo = p.protect === undefined ? (p.workersAskManager === false ? "owner" : "manager") : p.protect === "manager" ? "manager" : "owner";
  const shown = rows.filter((r) => r.row !== "main" && r.row !== own?.row).map(facts).filter((f) => f.asks.length || f.blocked.length);
  return { mode, on: mode !== "off", goesTo, ...(own ? { self: facts(own) } : {}), rows: shown, delegate: delegationOf(policy), order };
}

function budgetOf(config: Config): GuideState["budget"] {
  const { budget } = smartSettings(config).settings;
  const base = { on: budget.enabled, dailyUsd: budget.dailyUsd, ...(budget.weeklyUsd === undefined ? {} : { weeklyUsd: budget.weeklyUsd }) };
  if (!existsSync(budgetStatePath())) return base;
  const s = JSON.parse(readFileSync(budgetStatePath(), "utf8")) as { level?: unknown; spentTodayUsd?: unknown; at?: unknown };
  const today = typeof s.at === "string" && new Date(s.at).toDateString() === new Date().toDateString();
  return today && typeof s.level === "string" && typeof s.spentTodayUsd === "number" ? { ...base, level: s.level, spentTodayUsd: s.spentTodayUsd } : base;
}

function whoOf(host: string | undefined, session: string | undefined, rec: { agent: string; mode: string } | undefined, mainAgent: string | undefined): GuideState["who"] {
  if (host) return { role: "host-manager", started: `by the claude-manager host${rec ? `, ${rec.mode} mode` : ""}`, session: host, agent: rec?.agent ?? "manager" };
  if (session) return { role: "manager", started: "by a person running claude", session, ...(mainAgent ? { agent: mainAgent } : {}) };
  return { role: "owner", started: "from a terminal, outside Claude Code" };
}

/** Everything the guide shows about here and now. */
export async function guideState(o: { env?: Env; cwd?: string; host?: string; now?: Date } = {}): Promise<GuideState> {
  const env = o.env ?? process.env;
  const now = o.now ?? new Date();
  const problems: string[] = [];
  const part = async <T>(what: string, dflt: T, fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      problems.push(`${what} could not be read (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`);
      return dflt;
    }
  };
  const config = await part<Config | null>("config.json", null, loadConfig);
  const manifest = await part("manifest.json", { version: 1 as const, installs: {} }, loadManifest);
  const state = await part("host state", null, () => loadState());
  const host = idOf(o.host) ?? idOf(env[HOST_SESSION_ENV]);
  const session = idOf(env.CLAUDE_CODE_SESSION_ID);
  const installs = Object.values(manifest.installs);
  const who = whoOf(host, session, state?.managers.find((m) => m.id === host), installs.find((i) => i.mainAgent)?.mainAgent);
  const project = env.CLAUDE_PROJECT_DIR || projectRoot(o.cwd ?? process.cwd());
  const ids = [host, session].filter((x): x is string => !!x);
  const order = await part("owner orders", [] as string[], () => ids.flatMap((id) => activeOrder(nodePolicyFs, id, now)?.caps ?? []));
  const roles = config ? resolveRoles(config) : [];
  const names = roles.map((r) => r.name);
  const noProtection: GuideState["protection"] = { mode: "unknown", on: false, goesTo: "owner", rows: [], delegate: { caps: [], maxTtlMin: 0 }, order };
  const sleep = config?.policy?.sleep;
  const asleep = !!sleep && Date.parse(sleep.until) > now.getTime();
  return {
    cli: cliName(), absoluteCli: absoluteCli(), project, who,
    workers: await part("worker heartbeats", [], () =>
      ids.slice(0, 1).flatMap((id) => statusRows(id, now.getTime())).sort((a, b) => a.idleMs - b.idleMs).slice(0, WORKERS_MAX)
        .map((w) => ({ id: w.id, type: w.type, state: w.state, idleMin: Math.floor(w.idleMs / 60_000) }))),
    agents: roles.map((r) => ({ name: r.name, tier: r.tier, about: firstSentence(r.description) })),
    otherAgents: await part("agent files", [], () => [...new Set([...agentFiles(join(claudeDir(), "agents"), names), ...agentFiles(join(project, ".claude", "agents"), names)])]),
    protection: await part("protection", noProtection, () => (config ? protectionOf(config, who.agent, skippedPresets(manifest), order) : noProtection)),
    sleep: { on: asleep, ...(asleep ? { until: sleep.until, scope: sleep.scope ?? "all" } : {}) },
    budget: await part("budget", { on: false, dailyUsd: 0 }, () => budgetOf(config ?? ({} as Config))),
    host: await part("host", { running: false, managers: 0 }, () => { const pid = readPid(); return { running: pid !== null && pidAlive(pid), managers: state?.managers.length ?? 0 }; }),
    versions: await part("versions", { cli: pkg.version }, async () => {
      const live = (await liveInfo())?.version;
      return { cli: pkg.version, ...(live ? { live } : {}) };
    }),
    grants: await part("grants", [], () => readOverlays(nodePolicyFs)
      .filter((g) => Date.parse(g.until) > now.getTime() && (!g.by.startsWith(MANAGER_BY_PREFIX) || !ids.length || ids.some((id) => g.by === `${MANAGER_BY_PREFIX}${id}`)))
      .map(({ id, row, cap, until, by }) => ({ id, row, cap, until, by: by.startsWith(MANAGER_BY_PREFIX) ? "manager" : by }))),
    problems,
  };
}
