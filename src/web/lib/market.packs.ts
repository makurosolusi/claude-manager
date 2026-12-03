import type { PackHirePlanView, PackHireResult, PackRemoveResult } from "../../server/market.types.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { deleteDivision } from "./divisions.client.ts";
import { MARKET_API } from "./market.view.ts";

/** `author/slug` of a pack as two encoded path segments. */
export const packApiPath = (id: string): string => `${MARKET_API}/packs/${id.split("/").map(encodeURIComponent).join("/")}`;

/** Pack id (`author/slug`) of a division's `pack.ref` (`host/author/slug`). */
export const packIdOfRef = (ref: string): string => ref.slice(ref.indexOf("/") + 1);

/** Dry run: what hiring this pack would do (verified, nothing written). `divisionId` empty = the server's default. */
export const previewPackHire = (market: string, id: string, divisionId: string, etag: string) =>
  sendJson<{ preview: PackHirePlanView }>("POST", `${MARKET_API}/hire-division`, { market, id, divisionId: divisionId || undefined, dryRun: true }, etag).then((r) => r.preview);

/** Hires the pack as one all-or-nothing write; `version` pins what the owner just reviewed. */
export const hirePack = (market: string, id: string, version: string, divisionId: string, etag: string) =>
  sendJson<PackHireResult>("POST", `${MARKET_API}/hire-division`, { market, id, version, divisionId }, etag);

/** Deletes a pack division and, with `fireHired`, the agents it hired that nothing else uses. */
export const removePackDivision = (divisionId: string, fireHired: boolean, etag: string) =>
  sendJson<PackRemoveResult>("POST", `${MARKET_API}/remove-division`, { divisionId, fireHired }, etag);

/** The free id a 409 suggests (`try "slug-2"`), else null. */
export function suggestedDivisionId(err: unknown): string | null {
  return err instanceof ApiWriteError && err.status === 409 ? (/try "([^"]+)"/.exec(err.serverMessage)?.[1] ?? null) : null;
}

/** One-line summary of a remove: how many agents were fired and how many kept. */
export function removeText(name: string, r: Pick<PackRemoveResult, "fired" | "kept">): string {
  const fired = r.fired.length ? ` Fired ${r.fired.join(", ")}.` : "";
  const kept = r.kept.length ? ` Kept ${r.kept.map((k) => `${k.name} (${k.why})`).join("; ")}.` : "";
  return `${name} deleted.${fired}${kept}`;
}

/** Host part of a division's `pack.ref` (`host/author/slug`): picks the market the pack came from. */
export const hostOfRef = (ref: string): string => ref.slice(0, ref.indexOf("/"));

/** Link to a pack division's market detail; `host` selects its market (names can repeat, hosts cannot). */
export const packHref = (ref: string): string => `#/market?${new URLSearchParams({ tab: "divisions", host: hostOfRef(ref), pack: packIdOfRef(ref) })}`;

/** Deletes a division; with `fireHired` goes through remove-division. Answers the new etag and the sentence to show. */
export async function deleteWithText(d: { id: string; name: string }, fireHired: boolean, etag: string): Promise<{ etag: string; text: string }> {
  if (!fireHired) return { etag: (await deleteDivision(d.id, etag)).etag, text: `${d.name} deleted.` };
  const r = await removePackDivision(d.id, true, etag);
  return { etag: r.etag, text: removeText(d.name, r) };
}

/** Why a pack hire failed: `suggested` is a free division id (409); `stale` means the plan must be re-checked (412). */
export function hireFailure(err: unknown): { text: string; suggested: string | null; stale: boolean } {
  const suggested = suggestedDivisionId(err);
  if (err instanceof ApiWriteError && err.status === 412) return { text: "Your team or the market changed while this was open. The plan below was refreshed; review it and hire again.", suggested: null, stale: true };
  if (err instanceof ApiWriteError) return { text: suggested ? `${err.serverMessage}. Use the suggested id or pick another.` : err.serverMessage, suggested, stale: false };
  return { text: err instanceof Error ? err.message : String(err), suggested: null, stale: false };
}

/** Wraps `fn` so a call made while a previous one is pending is ignored (double submit guard). */
export function singleFlight<A extends unknown[]>(fn: (...a: A) => Promise<void>): (...a: A) => Promise<void> {
  let pending = false;
  return async (...a) => {
    if (pending) return;
    pending = true;
    try { await fn(...a); } finally { pending = false; }
  };
}
