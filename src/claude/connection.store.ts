import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { sha256 } from "../storage/json.file.ts";
import { backupConnectionText } from "./connection.backup.ts";
import { apiOf, modelsOf } from "./connection.parse.ts";
import { writeSecretFile } from "./connection.file.ts";
import type { ConnEntry, ConnKind, ConnList, ConnListSource } from "./connections.types.ts";

// The owner's connection list, `<appDir>/claude-connection.json`: the one source of truth the Claude page reads and
// writes and every spawn reads. Tokens live only here (0600); no view carries one. A version 1 file (one connection)
// reads as a list in memory and is written as version 2 only at the owner's next save, after a backup of its text.

export const connectionPath = (): string => join(appDir(), "claude-connection.json");
/** Ids a migrated v1 file gets; fixed, so reading it twice gives the same list. */
export const MIGRATED_TOKEN_ID = "default";
export const MIGRATED_LOGIN_ID = "login";

/** The file changed since the caller read it (the API answers 412). */
export class StaleConnectionError extends Error {
  constructor() {
    super("connection list changed outside this page; reload");
    this.name = "StaleConnectionError";
  }
}

/** The list as read: the file text (undefined when absent), the list, and the etag the next write must send. */
export interface LoadedList { text: string | undefined; list: ConnList; etag: string }

const conflict = (message: string) => new CliError(message, 1, "conflict");
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The empty list a machine starts with (children then inherit the environment as before). */
export const emptyList = (): ConnList => ({ version: 2, mode: "auto", setAt: "", source: "ui", entries: [] });

/** A stored entry, checked; `where` names the file in the error, never a value. */
function entryOf(v: unknown, where: string): ConnEntry {
  if (!isObj(v) || !str(v.id) || !str(v.name) || (v.kind !== "token" && v.kind !== "login")) throw conflict(`${where}: each entry needs id, name and kind "token" or "login"`);
  const kind = v.kind as ConnKind;
  if (kind === "token" && (!str(v.baseUrl) || !str(v.token))) throw conflict(`${where}: entry ${String(v.id)} needs baseUrl and token`);
  return {
    id: v.id as string, name: v.name as string, kind, ...(kind === "token" ? { baseUrl: v.baseUrl as string, token: v.token as string } : {}),
    ...(kind === "token" && apiOf(v.api) ? { api: apiOf(v.api) } : {}), ...(kind === "token" && modelsOf(v.models) ? { models: modelsOf(v.models) } : {}),
    ...(str(v.expiresOn) ? { expiresOn: v.expiresOn as string } : {}), tokenSetAt: str(v.tokenSetAt) ?? "",
    ...(v.paused === true ? { paused: true as const } : {}),
  };
}

/**
 * Parses list file text of either version. Version 1 `{mode:"custom",baseUrl,token}` becomes one token entry "Default",
 * `{mode:"account"}` one login entry; `setAt` is `fallbackAt` (the file's mtime) and the source "migrated". 409 when malformed.
 */
export function parseListText(text: string, where: string, fallbackAt: string): ConnList {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    throw conflict(`${where} is not valid JSON; restore a backup in Settings › Claude › Connections`);
  }
  if (!isObj(o)) throw conflict(`${where}: expected a JSON object`);
  if (o.version === undefined && (o.mode === "account" || o.mode === "custom")) {
    const base = { version: 2 as const, mode: "auto" as const, setAt: fallbackAt, source: "migrated" as const };
    if (o.mode === "account") return { ...base, entries: [{ id: MIGRATED_LOGIN_ID, name: "Claude login", kind: "login", tokenSetAt: fallbackAt }] };
    if (!str(o.baseUrl) || !str(o.token)) throw conflict(`${where}: custom API needs baseUrl and token`);
    return { ...base, entries: [{ id: MIGRATED_TOKEN_ID, name: "Default", kind: "token", baseUrl: o.baseUrl as string, token: o.token as string, tokenSetAt: fallbackAt }] };
  }
  if (o.version !== 2) throw conflict(`${where}: unsupported version`);
  if (o.mode !== "auto" && o.mode !== "manual") throw conflict(`${where}: mode must be "auto" or "manual"`);
  if (!Array.isArray(o.entries)) throw conflict(`${where}: entries must be a list`);
  const entries = o.entries.map((e) => entryOf(e, where));
  if (new Set(entries.map((e) => e.id)).size !== entries.length) throw conflict(`${where}: entry ids must be unique`);
  const source: ConnListSource = o.source === "restore" || o.source === "migrated" ? o.source : "ui";
  const preferred = str(o.preferred) && entries.some((e) => e.id === o.preferred) ? (o.preferred as string) : undefined;
  return { version: 2, mode: o.mode, ...(preferred ? { preferred } : {}), setAt: str(o.setAt) ?? fallbackAt, source, entries };
}

/** Reads the list file; an absent file is the empty list with etag "none". Never writes (a v1 file stays v1 on disk). */
export function loadList(): LoadedList {
  const path = connectionPath();
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { text: undefined, list: emptyList(), etag: "none" };
    throw new CliError(`cannot read ${path}: ${(err as Error).message}`, 1, "conflict");
  }
  return { text, list: parseListText(text, path, statSync(path).mtime.toISOString()), etag: sha256(text) };
}

/** The saved list (migrated in memory when the file is still version 1). */
export const readList = (): ConnList => loadList().list;

/**
 * Writes `next` when `etag` still matches the file (else StaleConnectionError), after saving the current text (of any
 * version) as a backup. Returns the new etag.
 */
export function writeList(next: ConnList, etag: string): string {
  const cur = loadList();
  if (cur.etag !== etag) throw new StaleConnectionError();
  if (cur.text !== undefined) backupConnectionText(cur.text);
  const out = `${JSON.stringify(next, null, 2)}\n`;
  writeSecretFile(connectionPath(), out);
  return sha256(out);
}

export { readConnection } from "./connection.compat.ts";
export type { ConnectionMode, StoredConnection } from "./connection.compat.ts";
