import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { canonicalId } from "./peers.crypto.ts";
import { cleanDeviceName } from "./peers.identity.ts";
import type { Trust } from "./peers.types.ts";

// The linked devices this device trusts: a row exists only after an invite was proven end to end. Keys are pinned here.

export interface Contact { deviceId: string; name: string; signPub: string; boxPub: string; trust: Trust; blocked: boolean; lastSeen: number | null }
interface Row { device_id: string; name: string; sign_pub: string; box_pub: string; trust: Trust; blocked: number; last_seen: number | null }

/** A device name as shown: one clean line (a relay or an invite card chose it, never trusted raw). */
const shownName = (name: string, id: string): string => cleanDeviceName(name) || id.slice(0, 8);
const toContact = (r: Row): Contact => ({ deviceId: r.device_id, name: shownName(r.name, r.device_id), signPub: r.sign_pub, boxPub: r.box_pub, trust: r.trust, blocked: r.blocked === 1, lastSeen: r.last_seen });

export const getContact = (db: Database, id: string): Contact | null => {
  const r = db.query("SELECT * FROM contacts WHERE device_id = ?").get(id) as Row | null;
  return r ? toContact(r) : null;
};

export const listContacts = (db: Database): Contact[] => (db.query("SELECT * FROM contacts ORDER BY name, device_id").all() as Row[]).map(toContact);

/** Adds or updates a contact; the block flag of an existing one is kept. */
export function saveContact(db: Database, c: Omit<Contact, "blocked" | "lastSeen"> & { lastSeen?: number | null }): void {
  db.query(`INSERT INTO contacts (device_id, name, sign_pub, box_pub, trust, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT(device_id) DO UPDATE SET name = excluded.name, sign_pub = excluded.sign_pub, box_pub = excluded.box_pub, trust = excluded.trust,
      last_seen = COALESCE(excluded.last_seen, contacts.last_seen)`).run(c.deviceId, shownName(c.name, c.deviceId), c.signPub, c.boxPub, c.trust, c.lastSeen ?? null);
  db.query("DELETE FROM meta WHERE key = ?").run(unlinkedKey(c.deviceId));
}

export const setBlocked = (db: Database, id: string, blocked: boolean): void => void db.query("UPDATE contacts SET blocked = ? WHERE device_id = ?").run(blocked ? 1 : 0, id);

const unlinkedKey = (id: string): string => `unlinked:${id}`;

/** Remembers that the owner unlinked this device, so nothing relinks it by itself (node auto-link); a later link made by hand clears it. */
export const markUnlinked = (db: Database, id: string): void => void db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, '1')").run(unlinkedKey(id));
export const wasUnlinked = (db: Database, id: string): boolean => db.query("SELECT 1 FROM meta WHERE key = ?").get(unlinkedKey(id)) !== null;

export function deleteContact(db: Database, id: string): void {
  db.query("DELETE FROM contacts WHERE device_id = ?").run(id);
  db.query("DELETE FROM outbox WHERE to_device = ?").run(id);
}

/** The contact `text` names: a device id (dashes and case ignored), a unique id prefix, or a unique device name. */
export function findContact(db: Database, text: string): Contact {
  const all = listContacts(db);
  const id = canonicalId(text);
  const hits = all.filter((c) => c.deviceId === id);
  const found = hits.length ? hits : id.length >= 4 ? all.filter((c) => c.deviceId.startsWith(id)) : [];
  const byName = found.length ? found : all.filter((c) => c.name.toLowerCase() === text.trim().toLowerCase());
  const [only] = byName;
  if (only && byName.length === 1) return only;
  throw new CliError(byName.length ? `"${text}" matches ${byName.length} devices: use the device id` : `no linked device "${text}" (see \`claude-manager peers list\`)`, 1, byName.length ? "invalid" : "not_found");
}
