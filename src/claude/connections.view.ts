import { CliError } from "../cli.error.ts";
import { listBackupFiles, readBackupText } from "./connection.backup.ts";
import { duplicatesOf, entryFp } from "./connection.fingerprint.ts";
import { connectionPath, loadList, parseListText, writeList, type LoadedList } from "./connection.store.ts";
import { daysUntil, expiryWarnings, pickConnection } from "./connections.pick.ts";
import { settingsEnvFindings } from "./connections.settings.ts";
import { healthNow, readState, resultNow } from "./connections.state.ts";
import type { ConnBackupView, ConnEntry, ConnectionsView, ConnEntryView, ConnResult, ConnUsedBy } from "./connections.types.ts";

// What the API and the CLI show of the connection list: fingerprints, health, expiry; never a token value.

const nobody = (): ConnUsedBy => ({ host: false, managers: [], workers: [] });

/** True when the latest recorded real call succeeded, false when it failed, null when none is recorded. */
export const connectedOf = (r: ConnResult | null): boolean | null =>
  !r || (!r.lastOk && !r.lastError) ? null : Boolean(r.lastOk && (!r.lastError || r.lastOk >= r.lastError.at));

/** One entry as shown. */
export function entryView(e: ConnEntry, health: ConnEntryView["health"], result: ConnResult | null, usedBy: ConnUsedBy, now = new Date(), duplicateOf: ConnEntryView["duplicateOf"] = null): ConnEntryView {
  return {
    id: e.id, name: e.name, kind: e.kind, baseUrl: e.baseUrl ?? null, fingerprint: e.kind === "token" ? entryFp(e) : null, tokenSetAt: e.tokenSetAt,
    expiresOn: e.expiresOn ?? null, api: e.api ?? "anthropic", models: e.models ?? null, expiresInDays: e.expiresOn ? daysUntil(e.expiresOn, now) : null, health,
    connected: connectedOf(result), lastOk: result?.lastOk ?? null, lastError: result?.lastError ?? null, expiredAt: result?.first401At ?? null, usedBy, quota: "unknown", duplicateOf,
  };
}

/**
 * The view of a loaded list; `cwd` adds that project's settings files to the env override check. `usedBy` comes from the
 * host's `connections.usedBy` verb; null = unknown (host down, or a caller that doesn't ask).
 */
export function viewOfLoaded({ list, text, etag }: LoadedList, cwd: string | null = null, usedBy: Record<string, ConnUsedBy> | null = null, now = new Date()): ConnectionsView {
  const state = readState();
  const pick = pickConnection(list, state, now);
  const used = usedBy ?? {};
  const dups = duplicatesOf(list.entries);
  return {
    mode: list.mode, preferred: list.preferred ?? null, setAt: text === undefined ? null : list.setAt || null, source: text === undefined ? null : list.source,
    entries: list.entries.map((e) => {
      const u = used[e.id] ?? nobody();
      return entryView(e, healthNow(e, state, now), resultNow(e, state), { ...u, host: u.host || pick.entry?.id === e.id }, now, dups.get(e.id) ?? null);
    }),
    usedByKnown: usedBy !== null, active: pick.entry?.id ?? null, allUnusable: pick.allUnusable, expiry: expiryWarnings(list, now), etag,
    envApiKey: Boolean(process.env.ANTHROPIC_API_KEY), settingsEnv: settingsEnvFindings(cwd),
  };
}

/** GET /api/claude/connections; `usedBy` as in viewOfLoaded. */
export const connectionsView = (cwd: string | null = null, usedBy: Record<string, ConnUsedBy> | null = null): ConnectionsView => viewOfLoaded(loadList(), cwd, usedBy);

/** The kept backups, newest first: names and fingerprints only. A backup that no longer parses shows no entries. */
export function backupsView(): ConnBackupView[] {
  return listBackupFiles().map(({ id, at, text }) => {
    let entries: ConnEntry[] = [];
    try {
      entries = parseListText(text, `backup ${id}`, at).entries;
    } catch (err) {
      if (!(err instanceof CliError)) throw err;
    }
    return { id, at, names: entries.map((e) => e.name), fingerprints: entries.map((e) => (e.kind === "token" ? entryFp(e) : null)) };
  });
}

/** Owner only: makes backup `id` the list again (the current list is backed up first). 412 on a stale etag. */
export function restoreBackup(id: unknown, etag: string, now = new Date()): void {
  const restored = parseListText(readBackupText(id), `backup ${String(id)}`, now.toISOString());
  writeList({ ...restored, setAt: now.toISOString(), source: "restore" }, etag);
}

