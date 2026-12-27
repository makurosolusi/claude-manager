import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { managersSettings } from "../config/config.managers.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { listContacts } from "../peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../peers/peers.db.ts";
import { allEntries } from "../peers/peers.directory.ts";
import type { Identity } from "../peers/peers.types.ts";
import { AGENT_NAMES, wordsOf, type NameAvoid } from "./manager.name.rules.ts";

// Reads the names of people (the owner, linked devices) and of the managers on linked devices.

const msg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The words of the owner's name. Throws on an unreadable config. */
const ownerWords = (): string[] => wordsOf(managersSettings(loadConfigSync()).settings.ownerName ?? "");

/** The words of the owner's name; null when the config can't be read. */
export function ownerNameWords(): ReadonlySet<string> | null {
  try {
    return new Set(ownerWords());
  } catch {
    return null; // the gate reads null as unsure and stays closed; the host's own config load reports the fault
  }
}

/** The names of people: the owner and every linked device; null when either can't be read. */
export function peopleWords(db: Database): ReadonlySet<string> | null {
  try {
    return new Set([...ownerWords(), ...listContacts(db).flatMap((c) => wordsOf(c.name))]);
  } catch {
    return null; // as above: unsure, so every name needs "@"
  }
}

/** Call names and former names of the managers on linked devices, from the directories already stored (no network). */
function linkedManagerNames(db: Database): string[] {
  // No identity and no local managers: only the stored directories of linked devices are left.
  const nobody: Identity = { deviceId: "", name: "", hiddenProjects: [] } as unknown as Identity;
  return allEntries(db, nobody, []).flatMap((e) => [e.call, ...(e.aliases ?? [])].filter((n): n is string => !!n));
}

/** What a new automatic name has to avoid. A source that can't be read is skipped and logged: the manager still gets a name. */
export function nameAvoid(log: (line: string) => void): NameAvoid {
  const never = new Set(AGENT_NAMES);
  const linked = new Set<string>();
  const failed: string[] = [];
  const attempt = (what: string, read: () => void) => {
    try {
      read();
    } catch (err) {
      failed.push(`${what}: ${msg(err)}`);
    }
  };
  attempt("config", () => ownerWords().forEach((w) => never.add(w)));
  attempt("linked devices", () => {
    if (!existsSync(peersDbPath())) return;
    const db = openPeersDb();
    try {
      listContacts(db).flatMap((c) => wordsOf(c.name)).forEach((w) => never.add(w));
      linkedManagerNames(db).forEach((n) => linked.add(n));
    } finally {
      db.close();
    }
  });
  if (failed.length) log(`call names: picking without some names to avoid (${failed.join("; ")})`);
  return { never, linked };
}
