import type { Op } from "./control.types.ts";
import { CORE_OPS } from "./ops.core.ts";
import { MANAGER_OPS } from "./ops.managers.ts";
import { SYSTEM_OPS } from "./ops.system.ts";

// Every API route has an operation, another command that does it, or an exemption with its reason (control.parity.test.ts).

export const OPS: readonly Op[] = [...CORE_OPS, ...MANAGER_OPS, ...SYSTEM_OPS];
export const findOp = (id: string): Op | undefined => OPS.find((o) => o.id === id);

/** A write another command already does, with that command's own rules. */
export interface Elsewhere { method: string; path: string; cli: string }
export const ELSEWHERE: readonly Elsewhere[] = [
  { method: "PUT", path: "/api/policy", cli: "policy apply" },
  { method: "POST", path: "/api/policy/preview", cli: "policy apply" },
  { method: "DELETE", path: "/api/policy", cli: "policy disable" },
  { method: "PATCH", path: "/api/policy/rows/:row", cli: "policy set" },
  { method: "PUT", path: "/api/policy/sleep", cli: "sleep on" },
  { method: "DELETE", path: "/api/policy/sleep", cli: "sleep off" },
  { method: "DELETE", path: "/api/authority/grants/:id", cli: "grant revoke" },
  { method: "POST", path: "/api/machine/cleanup/preview", cli: "machine cleanup" },
  { method: "POST", path: "/api/brain/_global/items", cli: "brain add" },
  { method: "POST", path: "/api/brain/_global/items/:id", cli: "brain edit" },
  { method: "POST", path: "/api/brain/_global/move", cli: "brain move" },
  { method: "POST", path: "/api/brain/:key/items/:id", cli: "brain pin" },
  { method: "PUT", path: "/api/brain/:key", cli: "brain edit" },
];

/** A write no command offers, and why. */
export interface Exempt { method: string; path: string; reason: string }
const CONSENT = "the owner's own consent: an agent answering it would approve itself";
export const EXEMPT: readonly Exempt[] = [
  { method: "POST", path: "/api/approvals/:id", reason: CONSENT },
  { method: "POST", path: "/api/policy/requests/:id", reason: CONSENT },
  { method: "PUT", path: "/api/authority/delegation", reason: "sets what a manager may grant itself: the owner changes it on the Policy page" },
  { method: "DELETE", path: "/api/authority/grants", reason: "revokes the owner's own grants as the owner; a manager revokes its own with `claude-manager grant revoke`" },
  { method: "POST", path: "/api/policy/suggestions/dismiss", reason: "hides a hint on the Policy page; protection settings are not part of these commands" },
  { method: "POST", path: "/api/devices/pair", reason: "pairing: the phone sends its one-time code" },
  { method: "POST", path: "/api/devices/pair-code", reason: "pairing: the code is a credential, shown only by `claude-manager devices pair`" },
  { method: "POST", path: "/api/brain/_global/candidates/:id", reason: "promoting a note to every project is recorded as the owner's decision; only the page offers it" },
  { method: "POST", path: "/api/brain/:key/undo", reason: "undo is recorded as the owner's; only the page offers it" },
];
