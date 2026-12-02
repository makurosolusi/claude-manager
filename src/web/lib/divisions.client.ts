import type { DivisionCreateBody, DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { holdNotice, type Notice } from "./agent.write.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { copyBody } from "./divisions.list.ts";
import { STALE_TEXT } from "./divisions.view.ts";
import { fmtProject } from "./format.ts";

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

/** Makes `path` default to the division; resolves false when it failed. */
export const addProject = (onWrite: DivisionWrite, d: Pick<DivisionView, "id" | "name">, path: string): Promise<boolean> =>
  onWrite((etag) => changeProjects(d.id, { add: path }, etag), () => ({ tone: "success", text: `New managers in ${fmtProject(path)} now start in ${d.name}.` }));

/** Stops `path` defaulting to the division; the notice carries Undo, which adds it back. */
export const removeProject = (onWrite: DivisionWrite, d: Pick<DivisionView, "id" | "name">, path: string): Promise<boolean> =>
  onWrite((etag) => changeProjects(d.id, { remove: path }, etag), () => ({
    tone: "success", text: `${fmtProject(path)} no longer opens ${d.name}.`, undo: () => void addProject(onWrite, d, path),
  }));

/** A failed division write as page text; `reload` is set for a 412 (someone else changed the config). */
export function divisionFailure(err: unknown): { text: string; reload: boolean } {
  if (err instanceof ApiWriteError) return err.status === 412 ? { text: STALE_TEXT, reload: true } : { text: err.serverMessage, reload: false };
  return { text: err instanceof Error ? err.message : String(err), reload: false };
}

/** Creates a copy of `d` ("<name> copy", same team and look) and opens it; throws like any write (see `divisionFailure`). */
export async function duplicateDivision(d: DivisionView, data: Pick<DivisionsResponse, "items" | "etag">): Promise<void> {
  const body = copyBody(d, new Set(data.items.map((x) => x.id)), new Set(data.items.map((x) => x.name)));
  await createDivision(body, data.etag);
  holdNotice({ tone: "success", text: `Created ${body.name}, a copy of ${d.name}.` }, `/divisions/${body.id}`);
  location.hash = `#/divisions/${encodeURIComponent(body.id)}`;
}
