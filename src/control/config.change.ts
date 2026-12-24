import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "../cli.error.ts";
import { budgetManagerIds, budgetStateOf, hostBudgetState } from "../commands/dashboard.budget.tick.ts";
import { appendAudit } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { applyConfig } from "../config/config.apply.ts";
import { managersSettings } from "../config/config.managers.ts";
import { smartSettings } from "../config/config.smart.ts";
import { type Config, loadConfig } from "../config/config.store.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import { auditChange, type Caller } from "./control.caller.ts";
import { runOp } from "./control.run.ts";
import { findSetting, type Setting, SETTINGS } from "./config.settings.ts";
import { findOp } from "./ops.catalog.ts";

const EXIT_USAGE = 2;
const bad = (s: Setting, want: string) => new CliError(`${s.key}: expected ${want}\nTry: claude-manager config get ${s.key}`, EXIT_USAGE);

/** The setting, or an error naming the close ones. */
export function settingOf(key: string | undefined): Setting {
  const s = key === undefined ? undefined : findSetting(key);
  if (s) return s;
  const last = key?.split(".").at(-1)?.toLowerCase() ?? "";
  const near = last ? SETTINGS.filter((x) => x.key.toLowerCase().includes(last)).map((x) => x.key) : [];
  throw new CliError(`${key === undefined ? "missing setting" : `no setting "${key}"`}${near.length ? `; close: ${near.join(", ")}` : ""}\nRun: claude-manager config list`, EXIT_USAGE);
}

export const allowed = (s: Setting): string =>
  `${s.values ? s.values.join("|") : s.range ? `${s.range[0]} to ${s.range[1]}` : s.type === "bool" ? "true|false" : s.type === "list" ? "A,B,..." : s.type}${s.nullable ? "|none" : ""}`;

/** `raw` (text from the command line, or a JSON value) as the setting's type. */
export function parseSetting(s: Setting, raw: unknown): unknown {
  if (s.nullable && (raw === null || raw === "none")) return null;
  const want = allowed(s);
  if (s.type === "bool") {
    if (raw === true || raw === "true" || raw === "on") return true;
    if (raw === false || raw === "false" || raw === "off") return false;
    throw bad(s, want);
  }
  if (s.type === "int" || s.type === "number") {
    const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() ? Number(raw) : NaN;
    if (!Number.isFinite(n) || (s.type === "int" && !Number.isInteger(n)) || (s.range && (n < s.range[0] || n > s.range[1]))) throw bad(s, `${s.type === "int" ? "a whole number " : "a number "}${want}`);
    return n;
  }
  if (s.type === "list") {
    const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",").map((x) => x.trim()).filter(Boolean) : null;
    if (!items || items.some((x) => typeof x !== "string")) throw bad(s, want);
    return items;
  }
  if (typeof raw !== "string" || !raw.trim() || (s.values && !s.values.includes(raw))) throw bad(s, want);
  return raw;
}

/** `config.json` with a plain key set, or removed when it is the default again. */
const withKey = (key: string, value: unknown, drop: boolean) => (c: Config): Config => {
  // A dotted key (nodes.*) lives nested in config.json, like smart.*.
  const next = key.includes(".") ? withSmart(c, key, drop ? null : value) : ((): Config => {
    const { [key]: _old, ...rest } = c as unknown as Record<string, unknown>;
    return (drop ? rest : { ...rest, [key]: value }) as unknown as Config;
  })();
  // The resolver's own rules (counts, origin form): a value it would not take is refused, not stored.
  const problem = managersSettings(next).warnings.find((w) => w.startsWith(`${key}:`));
  if (problem) throw new CliError(`${problem}\nTry: claude-manager config get ${key}`, EXIT_USAGE);
  return next;
};

/** A value that was already saved writes nothing, so nothing told the host: push what is saved. A real change is pushed by its save (PUT /api/smart), never here too. */
async function pushBudget(db: Database, now = new Date()): Promise<boolean> {
  const { settings } = smartSettings(await loadConfig(), now);
  const state = hostBudgetState(budgetStateOf(db, settings, now, budgetManagerIds(settings)), settings);
  return hostCall({ verb: "budget.state", args: { state } }).then(() => true, (e: unknown) => {
    if (e instanceof HostDownError) return false;
    throw e;
  });
}

export interface ConfigChange { ok: true; key: string; from: unknown; to: unknown; applies: Setting["applies"]; changed: boolean; dryRun?: true; hostNotified?: boolean }

/** The saved value behind a dotted key; undefined when it isn't in config.json. */
const rawOf = (c: Config, key: string): unknown => key.split(".").reduce<unknown>((v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined), c);

/** A copy of the config with one `smart.*` key set, or removed (null): what a dry run would leave. */
function withSmart(c: Config, key: string, value: unknown): Config {
  const next = structuredClone(c);
  const path = key.split(".");
  let at = next as unknown as Record<string, unknown>;
  for (const k of path.slice(0, -1)) at = (at[k] = at[k] && typeof at[k] === "object" ? at[k] : {}) as Record<string, unknown>;
  if (value === null) delete at[path.at(-1)!];
  else at[path.at(-1)!] = value;
  return next;
}

/**
 * Plain keys whose change can loosen protection: applyConfig's owner check (policy.owner.ts assertOwnerLoosens) asks for a terminal
 * "yes" unless the caller is the plain dashboard page. The dashboard over an ssh tunnel is not, so it must not offer them.
 */
export const LOOSENING_KEYS: ReadonlySet<string> = new Set(["marketAgentPublish", "telegram.closeApps"]);

/** Audits a refused change to a protection switch, whoever made it (`auditChange` records agents only). */
export function auditRefusal(caller: Caller, key: string): void {
  let failure: string | null;
  if (caller.agent) failure = auditChange(caller, `config.${key}`, false);
  else {
    try {
      mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
      failure = appendAudit({ ts: new Date().toISOString(), session_id: null, agent_id: null, role: caller.by, tool: "claude-manager", cap: null, decision: "error", rule: `refused-change:config.${key}`, mode: null });
    } catch (err) {
      failure = `audit append failed for ${key} (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
    }
  }
  if (failure) console.error(`claude-manager: ${failure}`);
}

/** Sets (or, without `raw`, resets) one setting with the page's side effects. */
export async function changeSetting(key: string | undefined, raw: { value: unknown } | null, o: { db: Database; caller: Caller; dryRun: boolean; /** If-Match of the dashboard: a plain key is written only while config.json still hashes to it. */ expectedEtag?: string }): Promise<ConfigChange> {
  const s = settingOf(key);
  // Before anything else, also a dry run: an agent may not choose which program the host runs.
  if (s.ownerOnly && o.caller.agent) {
    auditRefusal(o.caller, s.key);
    throw new CliError(`${s.key} is owner-only: the owner sets it on ${s.ownerOnly}, or with config set in their own terminal (not an agent session)`, 1, "conflict");
  }
  const to = raw ? parseSetting(s, raw.value) : s.default;
  const config = await loadConfig();
  const from = s.get(config);
  const smart = s.key.startsWith("smart.");
  // smart.* compares what is saved, not what it reads as: no key and a saved default mean different things there (a limit
  // pauses, a saved `enabled: false` also stops the per-manager limits). A reset removes the key.
  const changed = smart ? (rawOf(config, s.key) ?? null) !== (raw ? to : null) : JSON.stringify(from) !== JSON.stringify(to);
  const out: ConfigChange = { ok: true, key: s.key, from, to, applies: s.applies, changed };
  if (o.dryRun) {
    if (!s.op) withKey(s.key, to, !raw)(config);
    return { ...out, ...(smart ? { to: s.get(withSmart(config, s.key, raw ? to : null)) } : {}), dryRun: true };
  }
  // After the dry run: a check may run the value (claudePath runs `<path> --version`), which a dry run must not.
  // A list: only the entries being added, so removing one entry never fails on another kept entry that went stale.
  const kept = Array.isArray(from) ? new Set<unknown>(from) : new Set<unknown>();
  // A reset needs no proof: the built-in default is not the owner's input (and feedbackUrl's check refuses the real server under test).
  if (s.check && raw) for (const v of typeof to === "string" ? [to] : Array.isArray(to) ? to.filter((x) => !kept.has(x)) : []) await s.check(v);
  if (s.op) {
    let hostNotified: boolean | undefined;
    if (out.changed || !raw) {
      const { id, values } = s.op(smart && !raw ? null : to);
      const { result } = await runOp(findOp(id)!, values, { db: o.db, caller: o.caller });
      hostNotified = (result as { pushed?: boolean } | undefined)?.pushed === true; // the save itself told the host
    }
    // `to` is what it reads as now: without its key, `enabled` follows the saved limits.
    return smart ? { ...out, to: s.get(await loadConfig()), hostNotified: hostNotified ?? (await pushBudget(o.db)) } : out;
  }
  let done = false;
  try {
    // The dashboard page is the owner clicking: no caller, so a loosening passes; a terminal or an agent is checked.
    await applyConfig(withKey(s.key, to, !raw), { skipUnchanged: true, ...(o.caller.by === "dashboard" ? {} : { caller: o.caller }), ...(o.expectedEtag !== undefined ? { expectedEtag: o.expectedEtag } : {}) });
    done = true;
    return out;
  } finally {
    const failure = auditChange(o.caller, `config.${s.key}`, done);
    if (failure) console.error(`claude-manager: ${failure}`);
    // A terminal that was not (yet) given the owner's yes: a command can clear the agent marks, so record it too.
    if (!done && !o.caller.agent && o.caller.needs) auditRefusal(o.caller, s.key);
  }
}

export interface SettingRow { key: string; value: unknown; default: unknown; type: string; allowed: string; summary: string; applies: string }
export const settingRow = (s: Setting, c: Config): SettingRow => ({
  key: s.key, value: s.get(c), default: s.default, type: s.type, allowed: allowed(s), summary: s.summary, applies: s.applies,
});
