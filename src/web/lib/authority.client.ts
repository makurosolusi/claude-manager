import type { Capability, DelegationConfig, Grant } from "../../policy/policy.types.ts";
import { call } from "./managers.client.ts";
import { sendJson } from "./api.write.ts";

export const AUTHORITY_PATH = "/api/authority";
/** Capabilities the owner can let managers grant, in display order (push is bypass-only, never listed). */
export const SCOPE_CAPS: readonly Capability[] = ["read", "edit", "test", "shell", "web", "mcp", "git", "agents"];
const MINUTE_MS = 60_000;

export type AuthorityGrant = Grant & { managerId: string; project?: string };
export type DelegationPatch = Partial<Omit<DelegationConfig, "managers">> & { managers?: Record<string, Capability[]> | null };

export interface AuthorityResponse {
  delegation: DelegationConfig;
  policyEnabled: boolean;
  grants: AuthorityGrant[];
  /** Every manager the host knows (empty while it is down). */
  managers: { id: string; project: string }[];
  hostDown: boolean;
  today: { granted: number; used: number };
  etag: string;
}

const enc = encodeURIComponent;

/** Saves part of `policy.delegation` (If-Match = the etag of the last GET). */
export const saveDelegation = (patch: DelegationPatch, etag: string): Promise<Pick<AuthorityResponse, "delegation" | "etag">> =>
  sendJson("PUT", `${AUTHORITY_PATH}/delegation`, patch, etag);

/** Revokes one grant. */
export const revokeGrant = (g: Pick<AuthorityGrant, "managerId" | "id">) =>
  call<{ revoked: number }>("DELETE", `${AUTHORITY_PATH}/grants/${enc(g.managerId)}/${enc(g.id)}`);

/** Revokes every grant of every manager. */
export const revokeAllGrants = () => call<{ revoked: number }>("DELETE", `${AUTHORITY_PATH}/grants`, { confirm: true });

/** `caps` with `cap` added or removed, keeping display order. */
export const toggleCap = (caps: readonly Capability[], cap: Capability, on: boolean): Capability[] =>
  SCOPE_CAPS.filter((c) => (c === cap ? on : caps.includes(c)));

/** "2h 5m" / "45m" / "expired". */
export function timeLeft(until: string, now = Date.now()): string {
  const min = Math.floor((Date.parse(until) - now) / MINUTE_MS);
  if (min <= 0) return "expired";
  return min >= 60 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${min}m`;
}

/** Manager id → label for the override list: every known manager, then grant-only ones; a shared project gets its id prefix. */
export function managerNames(data: Pick<AuthorityResponse, "managers" | "grants">): Record<string, string> {
  const byId = new Map(data.managers.map((m) => [m.id, m.project]));
  for (const g of data.grants) if (g.project && !byId.has(g.managerId)) byId.set(g.managerId, g.project);
  const shared = (p: string) => [...byId.values()].filter((x) => x === p).length > 1;
  return Object.fromEntries([...byId].map(([id, p]) => [id, shared(p) ? `${p} · ${id.slice(0, 8)}` : p]));
}

/** "Managers granted 3 times · 12 uses today" */
export const todayLine = (t: AuthorityResponse["today"]): string =>
  `Managers granted ${t.granted} ${t.granted === 1 ? "time" : "times"} · ${t.used} ${t.used === 1 ? "use" : "uses"} today`;
