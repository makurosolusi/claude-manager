import type {
  ConnEntry, ConnErrorClass, ConnFailure, ConnHealth, ConnHealthNow, ConnList, ConnPick, ExpiryWarning, Fingerprint, SettingsEnvFinding,
} from "../claude/connections.types.ts";
import { cloudRouted, entryEnv, stripInherited } from "../claude/connection.env.ts";
import { entryFp } from "../claude/connection.fingerprint.ts";
import { readList } from "../claude/connection.store.ts";
import { expiryWarnings, pickConnection } from "../claude/connections.pick.ts";
import { settingsEnvFindings } from "../claude/connections.settings.ts";
import { healthNow, markFailure, readState, recordResult, setCurrent } from "../claude/connections.state.ts";

// What the host needs from the owner's connection list (src/claude/connection*.ts, T1). The registry and the failover
// controller only see this port, so tests drive them with an in-memory list.

export type Env = Record<string, string | undefined>;

export interface ConnectionsPort {
  /** The saved list (v1 migrated in memory); the empty list when never saved. */
  list(): ConnList;
  /** Health of `entry` now (stored health whose fp matches and whose `until` has not passed, else ok). */
  health(entry: ConnEntry, now: Date): ConnHealthNow;
  /** The entry for the next spawn: the sticky current one while usable, else from the top; `fromTop` skips current. */
  pick(now: Date, o?: { fromTop?: boolean }): ConnPick;
  /** Records a real failure of `entry`; idempotent per (id, fp): null when it was already marked (nothing to announce). */
  mark(entry: ConnEntry, failure: ConnFailure, now: Date): ConnHealth | null;
  /** Records a real call's outcome on `entry` (the honest "connected" state the Connections card shows). */
  result(entry: ConnEntry, outcome: { ok: true } | { ok: false; errorClass: ConnErrorClass }, now: Date): void;
  /** Makes `id` the sticky current entry (null = none). */
  setCurrent(id: string | null): void;
  /** The child env for `entry`: routing variables dropped, then its base URL and token (none for a login entry). */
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
    pick: (now, o) => {
      const state = readState();
      return pickConnection(readList(), o?.fromTop ? { ...state, current: undefined } : state, now);
    },
    mark: (entry, failure, now) => markFailure(byId(entry.id) ?? entry, failure, now),
    setCurrent,
    result: (entry, outcome, now) => recordResult(byId(entry.id) ?? entry, outcome, now),
    env: entryEnv,
    bare: stripInherited,
    cloudRouted,
    settingsEnv: settingsEnvFindings,
    expiry: (now) => expiryWarnings(readList(), now),
    fp: entryFp,
  };
}
