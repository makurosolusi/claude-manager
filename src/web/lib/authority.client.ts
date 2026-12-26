import type { Capability, DelegationConfig, PolicyRequest } from "../../policy/policy.types.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";
import { CAPABILITIES, GUARDED_CAPS } from "../../policy/policy.presets.ts";
import { words } from "../../lang/lang.ts";
import { call } from "./managers.client.ts";
import { managerName, type ManagerLabel } from "./plain.names.ts";
import { sendJson } from "./api.write.ts";

export const AUTHORITY_PATH = "/api/authority";
/** Every capability the owner can delegate, in display order. */
export const SCOPE_CAPS: readonly Capability[] = CAPABILITIES;
/** Push, secrets, control and delete: delegable, marked high risk. */
export const isHighRisk = (cap: Capability) => GUARDED_CAPS.includes(cap);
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

const SAY = words(
  {
    you: "You", sleep: "Sleep mode", expired: "expired",
    days: (d: number, h: number) => `${d}d ${h}h`, hours: (h: number, m: number) => `${h}h ${m}m`, mins: (m: number) => `${m}m`,
    today: (granted: number, used: number) =>
      `Managers granted ${granted} ${granted === 1 ? "time" : "times"} · ${used} ${used === 1 ? "use" : "uses"} today`,
  },
  {
    you: "Anda", sleep: "Mode tidur", expired: "sudah berakhir",
    days: (d, h) => `${d} hari ${h} jam`, hours: (h, m) => `${h} jam ${m} mnt`, mins: (m) => `${m} mnt`,
    today: (granted, used) => `Hari ini manager memberi izin ${granted} kali · dipakai ${used} kali`,
  },
);

/** "You", "Sleep mode" or the manager's name. */
export const byLabel = (by: string, manager: ManagerLabel = managerName): string =>
  by === "owner" ? SAY().you : by === "sleep" ? SAY().sleep : by.startsWith("manager:") ? manager(by.slice("manager:".length)) : by;

const DAY_MS = 86_400_000;
/** Local 24 h "HH:MM" of an ISO time, with the date ("2 Jan 15:00") when it is more than a day away. */
export const clock = (iso: string, now = Date.now()): string => {
  const hm = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
  return Date.parse(iso) - now > DAY_MS ? new Date(iso).toLocaleString([], { day: "numeric", month: "short", ...hm }) : new Date(iso).toLocaleTimeString([], hm);
};

const minutesLeft = (until: string, now: number): number => Math.floor((Date.parse(until) - now) / MINUTE_MS);
/** Less than a whole minute left. */
export const isOver = (until: string, now = Date.now()): boolean => minutesLeft(until, now) <= 0;

/** "3d 4h" / "2h 5m" / "45m" / "expired". */
export function timeLeft(until: string, now = Date.now()): string {
  if (isOver(until, now)) return SAY().expired;
  const min = minutesLeft(until, now);
  const perDay = DAY_MS / MINUTE_MS;
  if (min >= perDay) return SAY().days(Math.floor(min / perDay), Math.floor((min % perDay) / 60));
  return min >= 60 ? SAY().hours(Math.floor(min / 60), min % 60) : SAY().mins(min);
}

/** "Managers granted 3 times · 12 uses today" */
export const todayLine = (t: AuthorityResponse["today"]): string => SAY().today(t.granted, t.used);
