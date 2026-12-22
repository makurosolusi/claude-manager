import type { Contact } from "./peers.contacts.ts";

// What a linked device may do with this device's managers. By default every linked device, own ("mine") or a friend's ("contact"),
// sees and may message the managers of every project, except projects the owner denies it (`deny`) or hides from everyone. A friend's
// messages get an automatic reply (peers.desk.ts, which needs the call grant); no manager reads one without the owner's yes. Grants the owner stored stay as they are; only a contact with no stored
// value for a field gets these defaults (owner decision 2026-12-19, reversing 3.27.0's chat-only default). No row is rewritten.

/**
 * What the owner granted a contact; a field left out takes the trust level's default. `projects` limits directory and calls;
 * `deny` lists projects refused even when `projects` allows all. `talk` lets this device's managers talk to ours,
 * `ratePerHour` replaces the default arrival limit. `autoForward` (handles or "*") once let its messages past review: a stored one is
 * kept and ignored. `direct`: this device's messages go to the manager itself or not; unset takes the general setting (peers.settings.ts).
 */
export interface Perms { directory?: boolean; call?: boolean; projects?: string[]; deny?: string[]; talk?: boolean; direct?: boolean; autoForward?: string[]; ratePerHour?: number }
/** Perms after defaults: `projects` null means every (not hidden) project; `deny` lists the projects kept from this device. */
export interface Effective { directory: boolean; call: boolean; projects: string[] | null; deny: string[] }
export type Reach = "dir" | "call";

const DEFAULTS: Record<Contact["trust"], Omit<Effective, "deny">> = {
  mine: { directory: true, call: true, projects: null },
  contact: { directory: true, call: true, projects: null },
};
/** What a damaged stored value grants: nothing, so a broken row never opens more than the owner set (fail closed). */
const DAMAGED: Perms = { directory: false, call: false, projects: [] };

/** The contact's stored grants over its trust level's defaults (an unknown trust gets a friend's). */
export function effectivePerms(c: Pick<Contact, "trust" | "perms">): Effective {
  const base = DEFAULTS[c.trust] ?? DEFAULTS.contact;
  const p = c.perms ?? {};
  return {
    directory: typeof p.directory === "boolean" ? p.directory : base.directory,
    call: typeof p.call === "boolean" ? p.call : base.call,
    projects: Array.isArray(p.projects) ? p.projects.filter((x): x is string => typeof x === "string") : base.projects,
    deny: Array.isArray(p.deny) ? p.deny.filter((x): x is string => typeof x === "string") : [],
  };
}

type Asker = Pick<Contact, "trust" | "perms" | "blocked" | "state"> | null;

/** True when `c` holds the `dir` or `call` grant at all (for some project). No contact, a blocked or pending one: never. */
export function mayReachAny(c: Asker, what: Reach): boolean {
  if (!c || c.blocked || c.state !== "active") return false;
  const e = effectivePerms(c);
  return what === "dir" ? e.directory : e.call;
}

/** True when `c` may see (`dir`) or call and wake (`call`) the managers of `project`. */
export function mayReach(c: Asker, project: string, what: Reach): boolean {
  if (!c || !mayReachAny(c, what)) return false;
  const { projects, deny } = effectivePerms(c);
  if (deny.includes(project)) return false;
  return projects === null || projects.includes(project);
}

const isNames = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string");
/** Each limiting field is absent or of its type: a wrong type must not read as "absent" and so open the defaults. */
function wellTyped(o: Record<string, unknown>): boolean {
  const ok = (k: string, test: (v: unknown) => boolean) => o[k] === undefined || test(o[k]);
  const bool = (v: unknown) => typeof v === "boolean";
  return ok("directory", bool) && ok("call", bool) && ok("direct", bool) && ok("projects", isNames) && ok("deny", isNames);
}

/** Perms read from the stored JSON: none stored is null (the defaults apply); anything malformed grants nothing. */
export function parsePerms(raw: string | null): Perms | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as unknown;
    return o && typeof o === "object" && !Array.isArray(o) && wellTyped(o as Record<string, unknown>) ? (o as Perms) : { ...DAMAGED };
  } catch {
    return { ...DAMAGED }; // the defaults now open every project, so a damaged value must not fall back to them
  }
}
