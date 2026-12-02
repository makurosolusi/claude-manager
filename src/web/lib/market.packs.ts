import type { PackHirePlanView, PackHireResult, PackRemoveResult } from "../../server/market.types.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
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
