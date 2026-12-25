import { CliError } from "../cli.error.ts";
import { fileCapsStore, mappedModel, visionFor, type CapsState } from "../host/connection.caps.ts";
import { estimateRates, type Rates } from "../ingest/pricing.service.ts";
import { listBackupFiles, readBackupText } from "./connection.backup.ts";
import { CENTRAL_WINDOWS, routeOf, windowLive } from "./connection.quota.ts";
import { duplicatesOf, entryFp } from "./connection.fingerprint.ts";
import { connectionPath, loadList, parseListText, writeList, type LoadedList } from "./connection.store.ts";
import { daysUntil, expiryWarnings, pickConnection } from "./connections.pick.ts";
import { settingsEnvFindings } from "./connections.settings.ts";
import { healthNow, quotaNow, readState, resultNow } from "./connections.state.ts";
import type { ConnBackupView, ConnEntry, ConnectionsView, ConnEntryView, ConnQuotaRecord, ConnResult, ConnStateFile, ConnUsedBy } from "./connections.types.ts";

// What the API and the CLI show of the connection list: fingerprints, health, expiry; never a token value.

const nobody = (): ConnUsedBy => ({ host: false, managers: [], workers: [] });

/** Estimated USD per 1M tokens for one entry's heavy-work model (input and output). */
export interface ConnPrice { input: number; output: number }
/** Per-entry facts the Connections row shows (plan §12.6 F); never a token. */
export interface ConnRowFacts {
  /** Images the entry's heavy-work (opus) model can read: true, false, or null while unknown (counts as capable). */
  vision: boolean | null;
  /** Rough USD per 1M tokens for the entry's heavy-work model; null for login, Claude and unknown models. */
  price: ConnPrice | null;
}
export type ConnEntryRow = ConnEntryView & ConnRowFacts;
export type ConnectionsRowView = Omit<ConnectionsView, "entries"> & { entries: ConnEntryRow[] };

/** Injectable inputs for the row facts: tests pass caps and rates, so they never read the real caps file. */
export interface EntryFactsDeps {
  /** Vision caps state; absent = empty (the static rule only). viewOfLoaded reads `<hostDir>/connection.caps.json` when absent. */
  caps?: CapsState;
  /** Model price lookup; absent = `estimateRates` (provider family estimates; none for Claude models). */
  estimate?: (model: string) => Rates | undefined;
}
const EMPTY_CAPS: CapsState = { version: 1, caps: {} };

/** Vision fact for an entry's heavy-work (opus) tier: stored cap, else the static rule, else null (unknown). */
export const entryVision = (e: ConnEntry, caps: CapsState): boolean | null => visionFor(caps, e, entryFp(e), "opus");

/** Estimated USD per 1M tokens for the entry's mapped heavy-work (opus) provider model; null for login, Claude and unknown models. */
export function entryPrice(e: ConnEntry, estimate: (model: string) => Rates | undefined = estimateRates): ConnPrice | null {
  if (e.kind !== "token") return null;
  const model = mappedModel(e, "opus");
  const r = model ? estimate(model) : undefined;
  return r ? { input: r.inputTokens, output: r.outputTokens } : null;
}

/** True when the latest recorded real call succeeded, false when it failed, null when none is recorded. */
export const connectedOf = (r: ConnResult | null): boolean | null =>
  !r || (!r.lastOk && !r.lastError) ? null : Boolean(r.lastOk && (!r.lastError || r.lastOk >= r.lastError.at));

/** The quota shown: only from usage readings, so an entry known from a refusal alone looks as before. */
export function quotaView(q: ConnQuotaRecord | null): ConnEntryView["quota"] {
  if (!q?.readings?.length || q.limit <= 0) return "unknown";
  return { usedPct: Math.min(100, Math.floor((q.used / q.limit) * 100)), left: Math.max(0, q.limit - q.used), limit: q.limit, at: q.at };
}

/** The central account's windows shown for `e`'s route: only readings from before no reset since. */
export function centralView(e: ConnEntry, state: ConnStateFile, now = Date.now()): ConnEntryView["central"] {
  const record = e.kind === "token" && e.api !== "openai" ? state.central?.[routeOf(e)] : undefined;
  const live = CENTRAL_WINDOWS.flatMap((k) => (record?.[k] && windowLive(k, record[k], now) ? [[k, Math.floor(record[k].pct)] as const] : []));
  return live.length ? Object.fromEntries(live) : undefined;
}

/** One entry as shown. */
export function entryView(e: ConnEntry, health: ConnEntryView["health"], result: ConnResult | null, usedBy: ConnUsedBy, now = new Date(), duplicateOf: ConnEntryView["duplicateOf"] = null, deps: EntryFactsDeps = {}, quota: ConnQuotaRecord | null = null): ConnEntryRow {
  return {
    id: e.id, name: e.name, kind: e.kind, baseUrl: e.baseUrl ?? null, fingerprint: e.kind === "token" ? entryFp(e) : null, tokenSetAt: e.tokenSetAt,
    expiresOn: e.expiresOn ?? null, api: e.api ?? "anthropic", models: e.models ?? null, expiresInDays: e.expiresOn ? daysUntil(e.expiresOn, now) : null, health,
    connected: connectedOf(result), lastOk: result?.lastOk ?? null, lastError: result?.lastError ?? null, expiredAt: result?.first401At ?? null, usedBy, quota: quotaView(quota), duplicateOf,
    vision: entryVision(e, deps.caps ?? EMPTY_CAPS), price: entryPrice(e, deps.estimate),
    ...(e.paused ? { paused: true as const } : {}),
  };
}

/**
 * The view of a loaded list; `cwd` adds that project's settings files to the env override check. `usedBy` comes from the
 * host's `connections.usedBy` verb; null = unknown (host down, or a caller that doesn't ask). `deps` injects caps and
 * price rates for tests; absent, caps come from `<hostDir>/connection.caps.json` (a missing file reads as empty).
 */
export function viewOfLoaded({ list, text, etag }: LoadedList, cwd: string | null = null, usedBy: Record<string, ConnUsedBy> | null = null, now = new Date(), deps: EntryFactsDeps = {}): ConnectionsRowView {
  const state = readState();
  const pick = pickConnection(list, state, now);
  const used = usedBy ?? {};
  const dups = duplicatesOf(list.entries);
  const facts: EntryFactsDeps = { caps: deps.caps ?? fileCapsStore().load(), estimate: deps.estimate };
  return {
    mode: list.mode, preferred: list.preferred ?? null, setAt: text === undefined ? null : list.setAt || null, source: text === undefined ? null : list.source,
    entries: list.entries.map((e) => {
      const u = used[e.id] ?? nobody();
      const central = centralView(e, state, now.getTime());
      return { ...entryView(e, healthNow(e, state, now), resultNow(e, state), { ...u, host: u.host || pick.entry?.id === e.id }, now, dups.get(e.id) ?? null, facts, quotaNow(e, state)), ...(central ? { central } : {}) };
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

