import type {
  ConnCentralRecord, ConnEntry, ConnErrorClass, ConnFailure, ConnHealth, ConnHealthNow, ConnList, ConnPick, ConnQuota, ConnQuotaRecord, ConnUsage, ConnWarnLevel, ExpiryWarning, Fingerprint, SettingsEnvFinding,
} from "../claude/connections.types.ts";
import { cloudRouted, stripInherited } from "../claude/connection.env.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { readList } from "../claude/connection.store.ts";
import { expiryWarnings, pickConnection, type PickOptions } from "../claude/connections.pick.ts";
import { settingsEnvFindings } from "../claude/connections.settings.ts";
import { resumeEntry } from "../claude/connections.use.ts";
import { centralKept, healthNow, markFailure, noteQuota, quotaKept, quotaRead, readState, recordResult, resultNow, setCentral, setCurrent, setQuotaWarned } from "../claude/connections.state.ts";
import { routeEnv } from "../gateway/gateway.env.ts";

// What the host needs from the owner's connection list (src/claude/connection*.ts, T1). The registry and the failover
// controller only see this port, so tests drive them with an in-memory list.

export type Env = Record<string, string | undefined>;

export interface ConnectionsPort {
  /** The saved list (v1 migrated in memory); the empty list when never saved. */
  list(): ConnList;
  /** Health of `entry` now (stored health whose fp matches and whose `until` has not passed, else ok). */
  health(entry: ConnEntry, now: Date): ConnHealthNow;
  /** The entry for the next spawn: the sticky current one while usable, else from the top (PickOptions). */
  pick(now: Date, o?: PickOptions): ConnPick;
  /** Records a real failure of `entry`; idempotent per (id, fp): null when it was already marked (nothing to announce). */
  mark(entry: ConnEntry, failure: ConnFailure, now: Date): ConnHealth | null;
  /** Keeps the latest quota numbers a refusal on `entry` carried. */
  noteQuota(entry: ConnEntry, quota: ConnQuota): void;
  /** Keeps a usage reading and moves the quota mark by it (`quotaRead`, connections.state.ts). */
  quotaRead(entry: ConnEntry, usage: ConnUsage | "unlimited", now: Date): "back" | "held" | null;
  /** The kept quota of `entry`'s current token, or null. */
  quotaKept(entry: ConnEntry): ConnQuotaRecord | null;
  /** The kept central-account windows of a route (`routeOf`), or null. */
  centralKept(route: string): ConnCentralRecord | null;
  setCentral(route: string, record: ConnCentralRecord): void;
  setQuotaWarned(entry: ConnEntry, level: ConnWarnLevel | null): void;
  /** Records a real call's outcome on `entry` (the honest "connected" state the Connections card shows). */
  result(entry: ConnEntry, outcome: { ok: true } | { ok: false; errorClass: ConnErrorClass }, now: Date, owner?: boolean): void;
  /** A real call's outcome is recorded for `entry`'s current token (an entry with nothing to record counts as tested). */
  tested(entry: ConnEntry): boolean;
  /** Makes `id` the sticky current entry (null = none). */
  setCurrent(id: string | null): void;
  /** Saves `entry` as not paused (the owner's "Switch now" on a paused one). */
  resume(entry: ConnEntry, now: Date): void;
  /** The child env for `entry`: routing variables dropped, then its base URL and token (none for a login entry); an OpenAI-type entry gets the local gateway. */
  env(base: Env, entry: ConnEntry): Env;
  /** `base` without the credentials inherited from the host's own env (ANTHROPIC_BASE_URL, _AUTH_TOKEN, _API_KEY). */
  bare(base: Env): Env;
  /** The env routes Claude Code to Bedrock or Vertex (kept from the host env): the list does not decide then. */
  cloudRouted(base: Env): boolean;
  /** Claude settings files under `cwd` (and the user's) that set a connection variable under `env`. */
  settingsEnv(cwd: string): SettingsEnvFinding[];
  /** Entries whose expiry date is near or past. */
  expiry(now: Date): ExpiryWarning[];
  /** The fingerprint health is keyed on (`entryFp`). */
  fp(entry: ConnEntry): Fingerprint | null;
}

/** The port over the files in `<appDir>` (list, state), read fresh on every call so an owner's edit applies at the next spawn. */
export function fileConnections(): ConnectionsPort {
  const byId = (id: string) => readList().entries.find((e) => e.id === id);
  return {
    list: readList,
    health: (entry, now) => healthNow(entry, readState(), now),
    pick: (now, o) => pickConnection(readList(), readState(), now, o),
    mark: (entry, failure, now) => markFailure(byId(entry.id) ?? entry, failure, now),
    setCurrent,
    centralKept,
    setCentral,
    resume: (entry, now) => resumeEntry(entry.id, now),
    noteQuota: (entry, quota) => noteQuota(byId(entry.id) ?? entry, quota),
    quotaRead: (entry, usage, now) => quotaRead(byId(entry.id) ?? entry, usage, now),
    quotaKept: (entry) => quotaKept(byId(entry.id) ?? entry),
    setQuotaWarned: (entry, level) => setQuotaWarned(byId(entry.id) ?? entry, level),
    tested: (entry) => {
      const e = byId(entry.id) ?? entry;
      return entryFp(e) === null || resultNow(e, readState()) !== null;
    },
    result: (entry, outcome, now, owner) => recordResult(byId(entry.id) ?? entry, outcome, now, owner),
    env: routeEnv,
    bare: stripInherited,
    cloudRouted,
    settingsEnv: settingsEnvFindings,
    expiry: (now) => expiryWarnings(readList(), now),
    fp: entryFp,
  };
}
