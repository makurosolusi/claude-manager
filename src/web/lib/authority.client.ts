import type { Capability, DelegationConfig, PolicyRequest } from "../../policy/policy.types.ts";
import { HIGH_RISK_CAPS } from "../../policy/policy.delegation.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import { call } from "./managers.client.ts";
import { sendJson } from "./api.write.ts";

export const AUTHORITY_PATH = "/api/authority";
/** Every capability the owner can delegate, in display order. */
export const SCOPE_CAPS: readonly Capability[] = CAPABILITIES;
/** Push, secrets, control and delete: delegable, marked high risk. */
export const isHighRisk = (cap: Capability) => HIGH_RISK_CAPS.includes(cap);
const MINUTE_MS = 60_000;

export type DelegationPatch = Partial<DelegationConfig>;

export interface AuthorityResponse {
  delegation: DelegationConfig;
  policyEnabled: boolean;
  /** Active overlays from every source: owner, manager grants, sleep. */
  overlays: Overlay[];
  today: { granted: number; used: number };
  etag: string;
}

/** Saves part of `policy.delegation` (If-Match = the etag of the last GET). */
export const saveDelegation = (patch: DelegationPatch, etag: string): Promise<Pick<AuthorityResponse, "delegation" | "etag">> =>
  sendJson("PUT", `${AUTHORITY_PATH}/delegation`, patch, etag);

/** Revokes one overlay. */
export const revokeOverlay = (o: Pick<Overlay, "id">) => call<{ revoked: number }>("DELETE", `${AUTHORITY_PATH}/grants/${encodeURIComponent(o.id)}`);

/**
 * "Revoke now" on an Allow for 24 h: revokes the owner overlays that answer made (one per cell in `from`, all ending at
 * `until`). Ones already expired or revoked are gone from GET /api/authority, so there is nothing left to revoke.
 */
export async function revokeTemporary(temporary: NonNullable<PolicyRequest["temporary"]>): Promise<void> {
  const { overlays } = await call<Pick<AuthorityResponse, "overlays">>("GET", AUTHORITY_PATH);
  const mine = overlays.filter((o) => o.by === "owner" &&o.until === temporary.until && `${o.row}.${o.cap}` in temporary.from);
  for (const o of mine) await revokeOverlay(o);
}

/** Revokes every overlay. */
export const revokeAllOverlays = () => call<{ revoked: number }>("DELETE", `${AUTHORITY_PATH}/grants`, { confirm: true });

/** `caps` with `cap` added or removed, keeping display order. */
export const toggleCap = (caps: readonly Capability[], cap: Capability, on: boolean): Capability[] =>
  SCOPE_CAPS.filter((c) => (c === cap ? on : caps.includes(c)));

/** "You", "Sleep mode" or "Manager 1a2b3c4d". */
export const byLabel = (by: string): string =>
  by === "owner" ? "You" : by === "sleep" ? "Sleep mode" : by.startsWith("manager:") ? `Manager ${by.slice(8, 16)}` : by;

/** The unexpired overlay on `row.cap` that lasts longest, or undefined. */
export const cellOverlay = (overlays: readonly Overlay[], row: string, cap: Capability, now = Date.now()): Overlay | undefined =>
  overlays.filter((o) => o.row === row && o.cap === cap && Date.parse(o.until) > now).sort((a, b) => Date.parse(b.until) - Date.parse(a.until))[0];

const DAY_MS = 86_400_000;
/** Local 24 h "HH:MM" of an ISO time, with the date ("2 Jan 15:00") when it is more than a day away. */
export const clock = (iso: string, now = Date.now()): string => {
  const hm = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
  return Date.parse(iso) - now > DAY_MS ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", ...hm }) : new Date(iso).toLocaleTimeString([], hm);
};

/** Short cell label next to the clock icon: "until 07:00", or "until Jan 2" when more than a day away (the tooltip has the time). */
export const overlayLabel = (o: Pick<Overlay, "until">, now = Date.now()): string =>
  `until ${Date.parse(o.until) - now > DAY_MS ? new Date(o.until).toLocaleDateString([], { day: "numeric", month: "short" }) : clock(o.until, now)}`;

/** Tooltip of a temporary permission: "Allowed until 07:00 by Manager 1a2b3c4d. Reason: run the build." */
export function overlayTip(o: Pick<Overlay, "until" | "by" | "reason">): string {
  const who = o.by === "owner" ? "you" : o.by === "sleep" ? "sleep mode" : byLabel(o.by);
  return `Allowed until ${clock(o.until)} by ${who}.${o.reason ? ` Reason: ${o.reason}.`.replace(/\.\.$/, ".") : ""}`;
}

/** "3d 4h" / "2h 5m" / "45m" / "expired". */
export function timeLeft(until: string, now = Date.now()): string {
  const min = Math.floor((Date.parse(until) - now) / MINUTE_MS);
  if (min <= 0) return "expired";
  const perDay = DAY_MS / MINUTE_MS;
  if (min >= perDay) return `${Math.floor(min / perDay)}d ${Math.floor((min % perDay) / 60)}h`;
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}

/** "Managers granted 3 times · 12 uses today" */
export const todayLine = (t: AuthorityResponse["today"]): string =>
  `Managers granted ${t.granted} ${t.granted === 1 ? "time" : "times"} · ${t.used} ${t.used === 1 ? "use" : "uses"} today`;
