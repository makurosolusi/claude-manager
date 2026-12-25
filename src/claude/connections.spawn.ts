import { CliError } from "../cli.error.ts";
import { routeEnv } from "../gateway/gateway.env.ts";
import { stripInherited } from "./connection.env.ts";
import { readList } from "./connection.store.ts";
import { pickConnection } from "./connections.pick.ts";
import { readState } from "./connections.state.ts";
import type { ConnEntry, ConnPick } from "./connections.types.ts";

// The pick and env every Claude Code child outside a chat uses (one-shot calls, `claude auth status`/`login`), the same
// rule as chat spawns: only a listed connection, never a token inherited from the host's env; an empty list = the login.

type Env = Record<string, string | undefined>;

/** "none usable": the list has entries but every one is rejected or exhausted now; names when one frees up. */
export function noUsableMessage(pick: Pick<ConnPick, "waitUntil">, paused = false): string {
  if (pick.waitUntil) return `${paused ? "no Claude connection is usable (paused or used up)" : "every Claude connection is exhausted"} until ${pick.waitUntil}; try again then, or replace a token in Settings › Claude › Connections`;
  return paused
    ? "no Claude connection is usable (paused or rejected); resume one in Settings › Claude › Connections"
    : "no Claude connection is usable (all rejected); replace a token in Settings › Claude › Connections";
}

/** `env` without inherited credentials and routing variables: an empty list or a sign-in. */
export const bareEnv = (env: Env): Env => stripInherited(env);

/** The entry the next spawn uses: null for an empty list; 409 "none usable" when the list has none usable now. */
export function spawnEntry(now = new Date()): ConnEntry | null {
  const list = readList();
  if (!list.entries.length) return null;
  const pick = pickConnection(list, readState(), now);
  if (!pick.entry) throw new CliError(noUsableMessage(pick, list.entries.some((e) => e.paused)), 1, "conflict");
  return pick.entry;
}

/** The child env for the next spawn: the picked entry's, or the bare env for an empty list. Read at every call. */
export function spawnEnv(env: Env, now = new Date()): Env {
  const e = spawnEntry(now);
  return e ? routeEnv(env, e) : bareEnv(env);
}

/** True when the list is empty or holds a Claude login entry: then signing in is useful (set up in advance for failover). */
export const loginApplies = (): boolean => {
  const { entries } = readList();
  return !entries.length || entries.some((e) => e.kind === "login");
};
