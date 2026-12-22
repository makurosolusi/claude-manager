import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { HUMAN_TAIL, type Sender } from "./peers.chat.types.ts";
import { findContact, getContact, listContacts, setPerms, type Contact } from "./peers.contacts.ts";
import { canonicalId } from "./peers.crypto.ts";
import { deviceOfHandle } from "./peers.directory.ts";
import { messageSettings, saveMessageSettings, type MessageSettings } from "./peers.review.ts";

// The owner's switches for what managers may do with messages, kept in the one `messages:settings` row (peers.review.ts) and in
// each contact's grants:
//   stopAll      no manager sends anything; nothing from another device wakes a manager (peers.wake.ts holds it until resumed)
//   talk         managers may talk with the managers on friends' devices (the owner's own devices are not affected)
//   device talk  a contact's `perms.talk` false: no manager talk with that device's managers, either way
//   direct       another device's message goes to the manager itself, as a message it can only answer (peers.direct.ts); a contact's
//                `perms.direct` overrides it for that device
//   managersOff  these manager handles neither send to another manager nor are woken by one
// A person (the owner) may always post. Only the owner changes them: `peers messages settings` or PATCH message-settings.

export interface SettingsView extends MessageSettings { devicesOff: string[] }
export interface TalkScope { device?: string; manager?: string }

const MAX_HANDLE = 200;
const HANDLE_RE = /^[^/\s]+\/[^\x00-\x1f\x7f]+$/;
const isHuman = (h: string): boolean => h.endsWith(`/${HUMAN_TAIL}`);

/** The settings plus the devices whose managers may not talk with ours. */
export const settingsView = (db: Database): SettingsView =>
  ({ ...messageSettings(db), devicesOff: listContacts(db).filter((c) => c.perms?.talk === false).map((c) => c.deviceId) });

/** Whether a message from `c`'s device goes to the manager itself: the contact's own switch, else the general one. */
export const isDirect = (s: Pick<MessageSettings, "direct">, c: Pick<Contact, "perms"> | null): boolean => c?.perms?.direct ?? s.direct;

/** Why the manager `from` may not write to the other `members` now, or null when it may. A person is never refused here. */
export function talkRefusal(db: Database, from: Sender, members: readonly string[]): string | null {
  if (from.human) return null;
  const s = messageSettings(db);
  if (s.stopAll) return "the owner stopped all manager messages for now";
  if (s.managersOff.includes(from.handle)) return "the owner turned messages off for this manager";
  const me = deviceOfHandle(from.handle);
  for (const h of members) {
    if (h === from.handle || isHuman(h)) continue;
    if (s.managersOff.includes(h)) return `the owner turned messages off for ${h}`;
    const dev = deviceOfHandle(h);
    if (dev === me) continue;
    const c = getContact(db, dev);
    if (c?.perms?.talk === false) return `the owner turned manager talk off with ${c.name}`;
    if (c?.trust !== "mine" && !s.talk) return "the owner turned manager talk with friends' devices off";
  }
  return null;
}

/** Throws when `talkRefusal` refuses: the message is not sent and the manager is told why. */
export function assertMayTalk(db: Database, from: Sender, members: readonly string[]): void {
  const why = talkRefusal(db, from, members);
  if (why) throw new CliError(`${why}: not sent (only the owner can change this, with \`peers messages settings\`)`, 1, "conflict");
}

/**
 * The local managers in `targets` a message from `fromHandle` (on `contact`'s device, null for this one) may wake: none from a device
 * whose talk is off, and none that is turned off. A person's post on this device passes. Held messages stay readable in the thread.
 */
export function wakeTargets(db: Database, contact: Pick<Contact, "perms"> | null, human: boolean, targets: readonly string[]): string[] {
  if (human) return [...targets];
  if (contact?.perms?.talk === false) return [];
  const off = messageSettings(db).managersOff;
  return targets.filter((h) => !off.includes(h));
}

/** A manager handle as stored: "<device id>/<name>", the device id given with or without dashes. */
export function managerRef(text: string): string {
  const t = text.trim();
  if (t.length > MAX_HANDLE || !HANDLE_RE.test(t) || isHuman(t)) throw new CliError("--manager takes a manager handle: <device>/<name>", 1, "invalid");
  const at = t.indexOf("/");
  return `${canonicalId(t.slice(0, at))}${t.slice(at)}`;
}

/** Turns manager talk on or off for one device or one manager. Returns what was changed, for the audit. */
export function setTalk(db: Database, on: boolean, scope: TalkScope): { device?: string; manager?: string } {
  if (scope.device !== undefined) {
    const c = findContact(db, scope.device);
    const { talk: _drop, ...rest } = c.perms ?? {};
    setPerms(db, c.deviceId, on ? (Object.keys(rest).length ? rest : null) : { ...rest, talk: false });
    return { device: c.deviceId };
  }
  const handle = managerRef(scope.manager ?? "");
  const off = messageSettings(db).managersOff.filter((h) => h !== handle);
  saveMessageSettings(db, { managersOff: on ? off : [...off, handle] });
  return { manager: handle };
}
