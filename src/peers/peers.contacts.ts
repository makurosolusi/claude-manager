import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { canonicalId } from "./peers.crypto.ts";
import { cleanDeviceName } from "./peers.identity.ts";
import { parsePerms, type Perms } from "./peers.perms.ts";
import type { Trust } from "./peers.types.ts";

// The linked devices this device trusts: a row exists only after an invite was proven end to end. Keys are pinned here.

export type ContactState = "active" | "pending";
/** `perms` null means the trust level's defaults (peers.perms.ts); `via` is the device that introduced this one, if any. */
export interface Contact { deviceId: string; name: string; signPub: string; boxPub: string; trust: Trust; blocked: boolean; lastSeen: number | null; state: ContactState; perms: Perms | null; via: string | null }
interface Row { device_id: string; name: string; sign_pub: string; box_pub: string; trust: Trust; blocked: number; last_seen: number | null; state: string | null; perms: string | null; via: string | null }

/** A device name as shown: one clean line (a relay or an invite card chose it, never trusted raw). */
const shownName = (name: string, id: string): string => cleanDeviceName(name) || id.slice(0, 8);
const toContact = (r: Row): Contact => ({ deviceId: r.device_id, name: shownName(r.name, r.device_id), signPub: r.sign_pub, boxPub: r.box_pub, trust: r.trust, blocked: r.blocked === 1, lastSeen: r.last_seen,
  state: r.state === "pending" ? "pending" : "active", perms: parsePerms(r.perms), via: r.via });

export const getContact = (db: Database, id: string): Contact | null => {
  const r = db.query("SELECT * FROM contacts WHERE device_id = ?").get(id) as Row | null;
  return r ? toContact(r) : null;
};

export const listContacts = (db: Database): Contact[] => (db.query("SELECT * FROM contacts ORDER BY name, device_id").all() as Row[]).map(toContact);

type NewContact = Omit<Contact, "blocked" | "lastSeen" | "state" | "perms" | "via"> & Partial<Pick<Contact, "lastSeen" | "state" | "perms" | "via">>;

/** Adds or updates a contact; the block flag of an existing one is kept, and so are its state, perms and via unless given. */
export function saveContact(db: Database, c: NewContact): void {
  db.query(`INSERT INTO contacts (device_id, name, sign_pub, box_pub, trust, last_seen, state, perms, via) VALUES (?1, ?2, ?3, ?4, ?5, ?6, COALESCE(?7, 'active'), ?8, ?9)
    ON CONFLICT(device_id) DO UPDATE SET name = excluded.name, sign_pub = excluded.sign_pub, box_pub = excluded.box_pub, trust = excluded.trust,
      last_seen = COALESCE(excluded.last_seen, contacts.last_seen), state = COALESCE(?7, contacts.state), perms = COALESCE(?8, contacts.perms),
      via = COALESCE(?9, contacts.via)`).run(c.deviceId, shownName(c.name, c.deviceId), c.signPub, c.boxPub, c.trust, c.lastSeen ?? null, c.state ?? null, c.perms ? JSON.stringify(c.perms) : null, c.via ?? null);
  db.query("DELETE FROM meta WHERE key = ?").run(unlinkedKey(c.deviceId));
}

/** Stores what the owner granted `id`; null goes back to the trust level's defaults. */
export const setPerms = (db: Database, id: string, perms: Perms | null): void => void db.query("UPDATE contacts SET perms = ? WHERE device_id = ?").run(perms ? JSON.stringify(perms) : null, id);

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
