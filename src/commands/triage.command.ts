import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { applyConfig } from "../config/config.apply.ts";
import {
  TRIAGE_AUTO_MIN_AGREEMENT, TRIAGE_AUTO_MIN_DECISIONS, smartSettings, triageAutoEligible, type TriageMode,
} from "../config/config.smart.ts";
import { loadConfig, type Config } from "../config/config.store.ts";
import { hostCall, HostCallError, HostDownError } from "../host/host.client.ts";
import type { HostCall, TriageStatsResult } from "../host/host.types.ts";
import type { Command } from "./command.types.ts";

const MODES: readonly TriageMode[] = ["off", "shadow", "auto"];
const USAGE = `Usage: claude-manager triage [--json]
       claude-manager triage mode off|shadow|auto [--yes]

Show the approval-triage mode, its daily cap and the shadow stats from the running host.
  mode   switch triage; "auto" needs --yes and at least ${TRIAGE_AUTO_MIN_DECISIONS} shadow decisions at ${TRIAGE_AUTO_MIN_AGREEMENT * 100}% agreement with you`;

/** Seams for tests. */
export interface TriageDeps {
  call?: (req: HostCall) => Promise<unknown>;
  out?: (text: string) => void;
  err?: (text: string) => void;
}

/** The host's shadow stats, or null while the host is down or does not know the verb. */
export async function fetchTriageStats(call: (req: HostCall) => Promise<unknown> = (req) => hostCall(req)): Promise<TriageStatsResult | null> {
  try {
    return (await call({ verb: "triage.stats", args: {} })) as TriageStatsResult;
  } catch (e) {
    if (e instanceof HostDownError || e instanceof HostCallError) return null;
    throw e;
  }
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

async function setMode(mode: TriageMode, yes: boolean, call: NonNullable<TriageDeps["call"]>, out: (t: string) => void, err: (t: string) => void): Promise<number> {
  if (mode === "auto") {
    if (!yes) return err('triage mode auto acts on approvals without asking you: re-run with --yes'), 1;
    const s = await fetchTriageStats(call);
    if (!s) return err("triage mode auto refused: the host is not running, so the shadow stats cannot be checked"), 1;
    if (!triageAutoEligible(s.decisions, s.agreement)) {
      return err(`triage mode auto refused: ${s.decisions} shadow decisions at ${pct(s.agreement)} agreement (need ${TRIAGE_AUTO_MIN_DECISIONS} at ${pct(TRIAGE_AUTO_MIN_AGREEMENT)})`), 1;
    }
  }
  await applyConfig((config: Config) => {
    const raw = typeof config.smart === "object" && config.smart !== null ? (config.smart as Record<string, unknown>) : {};
    const triage = typeof raw.triage === "object" && raw.triage !== null ? (raw.triage as Record<string, unknown>) : {};
    return { ...config, smart: { ...raw, triage: { ...triage, mode } } } as Config;
  });
  out(`triage mode ${mode}`);
  return 0;
}

/** Runs `claude-manager triage ...`; returns the exit code (1 when `mode auto` is refused). */
export async function runTriage(args: string[], deps: TriageDeps = {}): Promise<number> {
  const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean", default: false }, yes: { type: "boolean", default: false } }, allowPositionals: true });
  const out = deps.out ?? ((t: string) => void console.log(t));
  const err = deps.err ?? ((t: string) => void console.error(t));
  const call = deps.call ?? ((req: HostCall) => hostCall(req));
  const [action, mode, ...rest] = positionals;
  if (action === "mode") {
    if (!MODES.includes(mode as TriageMode) || rest.length) throw new CliError(`triage mode: use ${MODES.join("|")}\n${USAGE}`);
    return setMode(mode as TriageMode, values.yes, call, out, err);
  }
  if (action !== undefined || values.yes) throw new CliError(USAGE);

  const { triage } = smartSettings(await loadConfig()).settings;
  const stats = await fetchTriageStats(call);
  if (values.json) {
    out(JSON.stringify({ mode: triage.mode, dailyCap: triage.dailyCap, stats: stats ? { ...stats, eligible: triageAutoEligible(stats.decisions, stats.agreement) } : null, available: stats !== null }));
    return 0;
  }
  out(`triage ${triage.mode}  daily cap ${triage.dailyCap} calls`);
  if (!stats) return out("stats unavailable (host not running)"), 0;
  out(`shadow decisions ${stats.decisions}${stats.since ? ` since ${stats.since}` : ""}, agreement ${pct(stats.agreement)}`);
  if (stats.today) out(`today ${stats.today.calls} triage calls · $${stats.today.spentUsd.toFixed(2)}`);
  out(triageAutoEligible(stats.decisions, stats.agreement) ? "auto is available (triage mode auto --yes)" : `auto not available yet (need ${TRIAGE_AUTO_MIN_DECISIONS} decisions at ${pct(TRIAGE_AUTO_MIN_AGREEMENT)})`);
  return 0;
}

export const triageCommand: Command = {
  name: "triage",
  summary: "Show or change the approval-triage mode",
  usage: USAGE,
  run: (args) => runTriage(args),
};
