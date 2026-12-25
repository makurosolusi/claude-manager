import { CliError } from "../cli.error.ts";
import { daysUntil } from "./connections.pick.ts";
import { parseApi, parseBaseUrl, parseModels, parseToken, tokenReuseProblem } from "./connection.parse.ts";
import type { ConnEntry, ConnList, ConnectionsInput } from "./connections.types.ts";

// Checks the PUT body (the whole list, in order) against the saved list. A token is never echoed in a message.

/** Most connections one machine keeps. */
export const MAX_CONNECTIONS = 20;
export const MAX_NAME_CHARS = 60;
const ID_RE = /^[\w-]{1,64}$/;
const NEW_ID_CHARS = 8;
const bad = (message: string) => new CliError(message);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A fresh entry id that `taken` doesn't hold. */
function newId(taken: Set<string>): string {
  for (;;) {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, NEW_ID_CHARS);
    if (!taken.has(id)) return id;
  }
}

/** One entry of the body: `id` keeps a saved entry (and, with `token` undefined, its token); no `id` adds one. */
function entryOf(v: unknown, n: number, prev: ConnList, taken: Set<string>, nowIso: string): ConnEntry {
  const at = `entries[${n}]`;
  if (!isObj(v)) throw bad(`${at}: expected an object`);
  if (v.id !== undefined && (typeof v.id !== "string" || !ID_RE.test(v.id))) throw bad(`${at}.id: expected an id from the list`);
  const old = v.id === undefined ? undefined : prev.entries.find((e) => e.id === v.id);
  if (v.id !== undefined && !old) throw bad(`${at}.id: unknown connection; reload the list`);
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name || name.length > MAX_NAME_CHARS) throw bad(`${at}.name: expected 1 to ${MAX_NAME_CHARS} characters`);
  if (v.kind !== "token" && v.kind !== "login") throw bad(`${at}.kind: expected "token" or "login"`);
  let expiresOn: string | undefined;
  if (v.expiresOn !== undefined && v.expiresOn !== null && v.expiresOn !== "") {
    if (typeof v.expiresOn !== "string" || daysUntil(v.expiresOn) === null) throw bad(`${at}.expiresOn: expected a date YYYY-MM-DD`);
    expiresOn = v.expiresOn;
  }
  const id = old?.id ?? newId(taken);
  taken.add(id);
  if (v.paused !== undefined && typeof v.paused !== "boolean") throw bad(`${at}.paused: expected true or false`);
  const paused = v.paused ?? old?.paused === true;
  const base = { id, name, ...(expiresOn ? { expiresOn } : {}), ...(paused ? { paused: true as const } : {}) };
  if (v.kind === "login") return { ...base, kind: "login", tokenSetAt: old?.kind === "login" ? old.tokenSetAt : nowIso };
  const baseUrl = parseBaseUrl(v.baseUrl);
  const kept = old?.kind === "token" ? old : undefined;
  const api = v.api === undefined || v.api === null ? kept?.api ?? "anthropic" : parseApi(v.api);
  const models = v.models === undefined ? kept?.models : v.models === null ? undefined : parseModels(v.models);
  const wire = { api, ...(models ? { models } : {}) };
  if (v.token !== undefined) return { ...base, ...wire, kind: "token", baseUrl, token: parseToken(v.token), tokenSetAt: nowIso };
  if (old?.kind !== "token" || !old.token) throw bad(`${at}.token: enter the token for "${name}"`);
  const problem = tokenReuseProblem(baseUrl, old.baseUrl);
  if (problem) throw bad(`${at}.${problem}`);
  return { ...base, ...wire, kind: "token", baseUrl, token: old.token, tokenSetAt: old.tokenSetAt };
}

/** The list to save from a PUT body; 400 with the failing field. At most one login entry; `preferred` must be listed. */
export function listFromInput(body: ConnectionsInput, prev: ConnList, now = new Date()): ConnList {
  if (body.mode !== "auto" && body.mode !== "manual") throw bad('mode: expected "auto" or "manual"');
  if (!Array.isArray(body.entries)) throw bad("entries: expected the whole list");
  if (body.entries.length > MAX_CONNECTIONS) throw bad(`entries: at most ${MAX_CONNECTIONS} connections`);
  const ids = body.entries.map((e) => (isObj(e) ? e.id : undefined)).filter((id) => id !== undefined);
  if (new Set(ids).size !== ids.length) throw bad("entries: each id at most once");
  const taken = new Set([...prev.entries.map((e) => e.id), ...(ids as string[])]);
  const nowIso = now.toISOString();
  const entries = body.entries.map((e, n) => entryOf(e, n, prev, taken, nowIso));
  if (entries.filter((e) => e.kind === "login").length > 1) throw bad("entries: the Claude login can be listed once");
  if (entries.length && entries.every((e) => e.paused)) throw bad("entries: at least one connection must stay active; resume another one before pausing or removing this one");
  let preferred: string | undefined;
  if (body.mode === "manual") {
    if (body.preferred !== undefined && body.preferred !== null && !entries.some((e) => e.id === body.preferred)) throw bad("preferred: pick a connection from the list");
    preferred = typeof body.preferred === "string" ? body.preferred : entries[0]?.id;
  }
  return { version: 2, mode: body.mode, ...(preferred ? { preferred } : {}), setAt: nowIso, source: "ui", entries };
}
