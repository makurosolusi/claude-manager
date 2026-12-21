import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CliError, type ErrorReason } from "../cli.error.ts";
import { loadConfig } from "../config/config.store.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { assertUrlUsable, feedbackUrl } from "./feedback.config.ts";
import { knownProjectKeys } from "./feedback.projects.ts";
import { readInboxToken } from "./feedback.tokens.ts";
import { BODY_MAX, cachePath, INBOX_ACTIONS, INBOX_STATUSES, NOTE_MAX, PROJECTS_MAX, READER_HINT, SEND_TIMEOUT_MS, TITLE_MAX, type InboxAction } from "./feedback.types.ts";
import type { InboxDetail, InboxItem } from "./feedback.view.types.ts";

export type { InboxItem };

/** Longest server error text echoed back. */
const ERROR_MAX = 200;
const FIELD_MAX = 80;
/** Rows one inbox read asks for (the server caps at 200). */
export const INBOX_LIMIT = 100;
/** Items the session-start cache counts per read. */
const CACHE_ITEMS = 200;
const CACHE_TITLES = 3;
/** Server status code -> how the CLI and the local API report it. */
const REASON_OF: Record<number, ErrorReason> = { 400: "invalid", 404: "not_found", 409: "conflict", 401: "conflict", 403: "conflict" };

/** One server row as an InboxItem; the server's text is cut and cleaned (it is written by other people's sessions). */
function toItem(raw: unknown): InboxItem {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown, max = FIELD_MAX) => cleanLine(typeof v === "string" ? v : "", max);
  const time = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : 0);
  return {
    id: Number(r.id), kind: text(r.kind), title: text(r.title, TITLE_MAX), status: text(r.status), project: text(r.project), machine: text(r.machine),
    cmVersion: text(r.cmVersion), count: typeof r.count === "number" ? r.count : 1, labels: (Array.isArray(r.labels) ? r.labels : []).map((l) => text(l)),
    claimedBy: typeof r.claimedBy === "string" ? text(r.claimedBy) : null, createdAt: time(r.createdAt), updatedAt: time(r.updatedAt),
  };
}

const timeOf = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : 0);

/** One report in full from `GET /v1/inbox/:id`; every text is cleaned and cut like a row's (it is written by other people's sessions). */
function toDetail(raw: unknown): InboxDetail {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (v: unknown, max: number) => cleanLine(typeof v === "string" ? v : "", max);
  const list = (v: unknown) => (Array.isArray(v) ? v : []).map((o) => (o && typeof o === "object" ? o : {}) as Record<string, unknown>);
  return {
    ...toItem(r), body: str(r.body, BODY_MAX), note: typeof r.note === "string" ? str(r.note, BODY_MAX) : null,
    occurrences: list(r.occurrences).map((o) => ({ body: str(o.body, BODY_MAX), cmVersion: str(o.cmVersion, FIELD_MAX), createdAt: timeOf(o.createdAt) })),
    comments: list(r.comments).map((c) => ({ author: str(c.author, FIELD_MAX), body: str(c.body, BODY_MAX), createdAt: timeOf(c.createdAt) })),
  };
}

/** Calls the server as a reader. Errors name the operation and the status (and the server's own words), never the token. */
async function reader(method: string, path: string, what: string, body?: unknown): Promise<unknown> {
  const held = await readInboxToken();
  if (!held) throw new CliError(`${what}: no reader token: ${READER_HINT}`, 1, "conflict", "no-reader-token");
  const url = feedbackUrl(await loadConfig());
  let res: Response;
  try {
    assertUrlUsable(url);
    res = await fetch(`${url}${path}`, {
      method,
      headers: { authorization: `Bearer ${held.token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual", // a redirect would carry the token to another host
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (err) {
    throw new CliError(`${what}: cannot reach ${url}: ${(err as Error).message}`, 1, "server");
  }
  const data = ((await res.json().catch(() => null)) ?? {}) as { error?: unknown; code?: unknown };
  if (res.ok) return data;
  const said = typeof data.error === "string" ? `: ${cleanLine(data.error, ERROR_MAX)}` : "";
  throw new CliError(`${what}: server answered ${res.status}${said}`, 1, REASON_OF[res.status] ?? "server", typeof data.code === "string" ? cleanLine(data.code, FIELD_MAX) : undefined);
}

/** Items newest first. `projects` limits to those project keys (omit for everything the token may see). */
export async function fetchInbox(opts: { status?: string; projects?: string[]; limit?: number } = {}): Promise<InboxItem[]> {
  const { status, projects, limit = INBOX_LIMIT } = opts;
  if (status && !(INBOX_STATUSES as readonly string[]).includes(status)) throw new CliError(`unknown status "${status.slice(0, FIELD_MAX)}"; expected one of ${INBOX_STATUSES.join(", ")}`);
  const q = new URLSearchParams({ ...(status ? { status } : {}), ...(projects?.length ? { project: projects.slice(0, PROJECTS_MAX).join(",") } : {}), limit: String(limit) });
  const data = (await reader("GET", `/v1/inbox?${q}`, "feedback inbox")) as { items?: unknown[] };
  return (data.items ?? []).map(toItem);
}

/** One report with its body, repeats and comments. */
export async function fetchItem(id: number): Promise<InboxDetail> {
  if (!Number.isInteger(id) || id < 1) throw new CliError("the item id must be a positive whole number", 1, "not_found");
  return toDetail(await reader("GET", `/v1/inbox/${id}`, `feedback show ${id}`));
}

/** Takes, releases or resolves (with an optional note) one item. The server decides: a taken item answers 409 "taken by <name>". */
export async function inboxAction(id: number, action: InboxAction, note?: string): Promise<unknown> {
  if (!(INBOX_ACTIONS as readonly string[]).includes(action)) throw new CliError(`unknown action "${String(action).slice(0, FIELD_MAX)}"; expected one of ${INBOX_ACTIONS.join(", ")}`);
  // Not "invalid": an id that is no item number names no item, like a 404 from the server.
  if (!Number.isInteger(id) || id < 1) throw new CliError("the item id must be a positive whole number", 1, "not_found");
  if (note && note.length > NOTE_MAX) throw new CliError(`the note is longer than ${NOTE_MAX} characters`);
  const verb = action === "take" ? "claim" : action;
  return reader("POST", `/v1/inbox/${id}/${verb}`, `feedback ${action} ${id}`, action === "resolve" && note ? { note } : {});
}

/** What the session-start hook reads: how many new items wait per project key, plus up to 3 titles each. */
export interface NewCache { at: number; projects: Record<string, { count: number; titles: string[] }> }

/**
 * Writes the small count file the session-start hook reads; the host calls this, the hook never touches the network.
 * Returns false (and writes nothing) when no reader token is set: that is the normal case, not an error.
 */
export async function refreshNewCache(): Promise<boolean> {
  if (!(await readInboxToken())) return false;
  const items = await fetchInbox({ status: "new", projects: knownProjectKeys(), limit: CACHE_ITEMS });
  const projects: NewCache["projects"] = {};
  for (const i of items) {
    const p = (projects[i.project] ??= { count: 0, titles: [] });
    p.count++;
    if (p.titles.length < CACHE_TITLES) p.titles.push(i.title);
  }
  const path = cachePath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: Date.now(), projects } satisfies NewCache), { mode: 0o600 });
  renameSync(tmp, path);
  return true;
}
