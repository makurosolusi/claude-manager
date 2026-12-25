import { CliError } from "../cli.error.ts";
import { entryFp } from "./connection.fingerprint.ts";
import { loadList, readList, writeList } from "./connection.store.ts";
import { appendHistory, hostLabel } from "./connections.history.ts";
import { pickConnection } from "./connections.pick.ts";
import { healthNow, readState, setCurrent } from "./connections.state.ts";
import type { ConnEntry, ConnList, ConnRef, ConnSwitchEvent } from "./connections.types.ts";

// The owner's "Switch now" / `connection use <name>`: makes one listed connection the sticky current one and writes an
// "owner-pick" history line. New spawns use it at once; the host moves running sessions at their next turn boundary.

const refOf = (e: ConnEntry): ConnRef => ({ id: e.id, name: e.name, fp: entryFp(e) });

/** The listed entry with this id, or else this name (case-insensitive); 404 otherwise. */
export function findEntry(list: ConnList, idOrName: unknown): ConnEntry {
  if (typeof idOrName !== "string" || !idOrName.trim()) throw new CliError("expected a connection id or name from the list");
  const want = idOrName.trim();
  const e = list.entries.find((x) => x.id === want) ?? list.entries.find((x) => x.name.toLowerCase() === want.toLowerCase());
  if (!e) throw new CliError(`no connection named "${want}"; list them with: claude-manager connection list`, 1, "not_found");
  return e;
}

/** Saves entry `id` as not paused; nothing is written when it already is. */
export function resumeEntry(id: string, now = new Date()): void {
  const { list, etag } = loadList();
  if (!list.entries.some((e) => e.id === id && e.paused)) return;
  const entries = list.entries.map((e) => {
    if (e.id !== id) return e;
    const { paused: _, ...rest } = e;
    return rest;
  });
  writeList({ ...list, entries, setAt: now.toISOString(), source: "ui" }, etag);
}

/** Owner only (callers check): makes `idOrName` the current connection, resuming a paused one. 409 when it is rejected (replace its token first). */
export function ownerPick(idOrName: unknown, now = new Date()): ConnSwitchEvent {
  const list = readList();
  const to = findEntry(list, idOrName);
  const state = readState();
  if (healthNow(to, state, now).status === "dead") throw new CliError(`${to.name} was rejected (401/403); replace its token in Settings › Claude › Connections first`, 1, "conflict");
  const from = pickConnection(list, state, now).entry;
  resumeEntry(to.id, now);
  setCurrent(to.id);
  const ev: ConnSwitchEvent = { at: now.toISOString(), host: hostLabel(), from: from ? refOf(from) : null, to: refOf(to), cause: "owner", managers: [], workers: 0, kind: "owner-pick" };
  appendHistory(ev);
  return ev;
}
