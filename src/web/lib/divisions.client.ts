import type { DivisionCreateBody, DivisionsResponse } from "../../server/divisions.types.ts";
import type { Notice } from "./agent.write.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { STALE_TEXT } from "./divisions.view.ts";

const BASE = "/api/divisions";
const item = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

/** Writes of the Divisions pages; each answers with the fresh list and etag. */
export const createDivision = (body: DivisionCreateBody, etag: string) => sendJson<DivisionsResponse>("POST", BASE, body, etag);
export const editDivision = (id: string, patch: Record<string, string>, etag: string) => sendJson<DivisionsResponse>("PATCH", item(id), patch, etag);
export const deleteDivision = (id: string, etag: string) => sendJson<DivisionsResponse>("DELETE", item(id), undefined, etag);
export const changeRoster = (id: string, change: { assign?: string[]; unassign?: string[] }, etag: string) => sendJson<DivisionsResponse>("POST", `${item(id)}/roster`, change, etag);
/** Adds (`add`) or removes (`remove`) a project folder that defaults to this division. */
export const changeProjects = (id: string, change: { add?: string; remove?: string }, etag: string) => sendJson<DivisionsResponse>("POST", `${item(id)}/projects`, change, etag);

/** Runs one write against the latest etag; `ok` builds the success notice. Resolves false when it failed (the page shows why and reloads). */
export type DivisionWrite = (work: (etag: string) => Promise<DivisionsResponse>, ok: (r: DivisionsResponse) => Notice) => Promise<boolean>;

/** A failed division write as page text; `reload` is set for a 412 (someone else changed the config). */
export function divisionFailure(err: unknown): { text: string; reload: boolean } {
  if (err instanceof ApiWriteError) return err.status === 412 ? { text: STALE_TEXT, reload: true } : { text: err.serverMessage, reload: false };
  return { text: err instanceof Error ? err.message : String(err), reload: false };
}
