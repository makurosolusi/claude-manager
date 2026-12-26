import type { Database } from "bun:sqlite";
import type { SessionLookup } from "../attachments/attachments.usage.ts";
import { CliError } from "../cli.error.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/host.types.ts";
import { sayingTitles } from "./chat.title.facts.ts";
import { privatePath } from "./privacy.state.ts";
import { chatTitle, FIRST_PROMPT_SQL, titleLine } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";

// What the storage routes know of a chat (project, title, the manager that opens it), and their error answer.

const HTTP_SERVER_ERROR = 500;

/** The manager that runs a session: its id (what `#/workspace?chat=` opens) and the chat name the sidebar shows. */
export interface SessionManager { id: string; title?: string }

/** The manager of each session a manager runs or started as, from one read of the host state. */
export function managersBySession(): Map<string, SessionManager> {
  const out = new Map<string, SessionManager>();
  let managers: Pick<ManagerRecord, "id" | "sessionId" | "name" | "title">[];
  try {
    managers = loadState().managers;
  } catch (err) {
    // A broken state file costs only the chat links; the host reports and repairs it.
    console.warn(`storage: chat links skipped, host state unreadable: ${(err as Error).message}`);
    return out;
  }
  for (const m of managers) {
    if (typeof m.id !== "string") continue;
    const found = { id: m.id, title: titleLine(m.name ?? m.title ?? null) };
    out.set(m.id, found);
    if (typeof m.sessionId === "string") out.set(m.sessionId, found);
  }
  return out;
}

/**
 * Sessions from the server's db, with the manager that runs each (one host-state read per lookup, never one per row): the
 * project id is the one GET /api/workspace/roots shows (masked in privacy mode).
 */
export const sessionLookup = (db: Database, managers: () => Map<string, SessionManager> = managersBySession): SessionLookup => (ids) => {
  if (!ids.length) return new Map();
  const rows = db.query<{ id: string; project_cwd: string | null; title: string | null; main_agent: string | null; first: string | null }, [string]>(
    `SELECT s.id, s.project_cwd, s.title, s.main_agent, ${FIRST_PROMPT_SQL} AS first FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?))`,
  ).all(JSON.stringify(ids));
  const byManager = managers();
  const named = rows.map((r) => ({ ...r, title: chatTitle(r, r.project_cwd ?? "") }));
  const better = sayingTitles(db, named); // "baru" says nothing: the history list names such a chat by a later message
  return new Map(named.map((r) => {
    const manager = byManager.get(r.id);
    return [r.id, { root: r.project_cwd ? privatePath(r.project_cwd) : null, title: manager?.title || (better.get(r.id) ?? r.title), ...(manager ? { managerId: manager.id } : {}) }];
  }));
};

/** A request error as its status; an unexpected one is logged in full and answered without its text, which can name files on this computer. */
export function storageError(err: unknown, what: string): Response {
  if (err instanceof CliError) return errorResponse(err, what);
  console.error(`storage: ${what}: ${(err as Error).message}`);
  return fail(HTTP_SERVER_ERROR, `${what} failed; the details are in the dashboard log`);
}
