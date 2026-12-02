import type { DivisionCreateBody, DivisionsResponse } from "../../server/divisions.types.ts";
import { sendJson } from "./api.write.ts";

const BASE = "/api/divisions";
const item = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

/** Writes of the Divisions page; each answers with the fresh list and etag. */
export const createDivision = (body: DivisionCreateBody, etag: string) => sendJson<DivisionsResponse>("POST", BASE, body, etag);
export const editDivision = (id: string, patch: Record<string, string>, etag: string) => sendJson<DivisionsResponse>("PATCH", item(id), patch, etag);
export const deleteDivision = (id: string, etag: string) => sendJson<DivisionsResponse>("DELETE", item(id), undefined, etag);
export const changeRoster = (id: string, change: { assign?: string[]; unassign?: string[] }, etag: string) => sendJson<DivisionsResponse>("POST", `${item(id)}/roster`, change, etag);
