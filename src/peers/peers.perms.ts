import type { Contact } from "./peers.contacts.ts";

// What a linked device may do with this device's managers. Own devices ("mine") may do everything; a friend ("contact") may only
// chat unless the owner grants more, and then only for the projects listed. Projects hidden by the owner stay hidden from everyone.

/**
 * What the owner granted a contact; a field left out takes the trust level's default. `projects` limits directory and calls;
 * `deny` lists projects refused even when `projects` allows all. `talk` lets this device's managers talk to ours, `autoForward`
 * (handles or "*") lets its messages past review, `ratePerHour` replaces the default arrival limit.
 */
export interface Perms { directory?: boolean; call?: boolean; projects?: string[]; deny?: string[]; talk?: boolean; autoForward?: string[]; ratePerHour?: number }
/** Perms after defaults: `projects` null means every (not hidden) project. */
export interface Effective { directory: boolean; call: boolean; projects: string[] | null }
export type Reach = "dir" | "call";

const DEFAULTS: Record<Contact["trust"], Effective> = {
  mine: { directory: true, call: true, projects: null },
  contact: { directory: false, call: false, projects: [] },
};

/** The contact's stored grants over its trust level's defaults (an unknown trust gets a friend's). */
export function effectivePerms(c: Pick<Contact, "trust" | "perms">): Effective {
  const base = DEFAULTS[c.trust] ?? DEFAULTS.contact;
  const p = c.perms ?? {};
  return {
    directory: typeof p.directory === "boolean" ? p.directory : base.directory,
    call: typeof p.call === "boolean" ? p.call : base.call,
    projects: Array.isArray(p.projects) ? p.projects.filter((x): x is string => typeof x === "string") : base.projects,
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
  const { projects } = effectivePerms(c);
  if (Array.isArray(c.perms?.deny) && c.perms.deny.includes(project)) return false;
  return projects === null || projects.includes(project);
}

/** Perms read from the stored JSON; anything malformed counts as none (the defaults apply). */
export function parsePerms(raw: string | null): Perms | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(raw) as unknown;
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Perms) : null;
  } catch {
    return null; // a damaged value falls back to the safe defaults of the trust level
  }
}
