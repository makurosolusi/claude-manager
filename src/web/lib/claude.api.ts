import { useState } from "react";
import type { FileView, HookRow, MdEntry, McpView, SettingsView, WritableScope } from "../../server/claude.types.ts";
import { getJson, useApi, withQuery, type ApiState } from "./api.client.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";

const BASE = "/api/claude";
/** Shown for a 412: the file moved on disk since the tab loaded. */
export const STALE_TEXT = "Changed on disk. Reload";
/** Shown for a 503 `install-claude` answer. */
export const NO_CLI_TEXT = "Claude Code CLI not found on PATH";
/** Plugin routes ignore If-Match; the shared sender wants some value. */
const ANY = "*";

export interface HooksView { hooks: HookRow[]; etags: Record<string, string> }
export type { McpView };
export interface PluginAction { action: "enable" | "disable" | "install" | "uninstall" | "update"; id: string; scope: string; confirm?: boolean }

/** `GET /hooks` answers rows plus per-file etags; tolerate a bare array (no etags) too. */
export function normHooks(raw: unknown): HooksView {
  if (Array.isArray(raw)) return { hooks: raw as HookRow[], etags: {} };
  const o = (raw ?? {}) as { hooks?: HookRow[]; rows?: HookRow[]; etags?: Record<string, string> };
  return { hooks: o.hooks ?? o.rows ?? [], etags: o.etags ?? {} };
}

/** Readable text for a failed read or write; 412 and a missing CLI get their fixed copy. */
export function claudeError(err: unknown): { text: string; reload: boolean } {
  if (err instanceof ApiWriteError) {
    if (err.status === 412) return { text: STALE_TEXT, reload: true };
    if (err.status === 503) return { text: NO_CLI_TEXT, reload: false };
    return { text: err.serverMessage, reload: false };
  }
  return { text: err instanceof Error ? err.message : String(err), reload: false };
}

/** One tab's data: fetches only `route` (under /api/claude) for `project`; `tick` forces a refetch. */
export const useClaude = <T>(route: string, project: string | undefined, tick: number, extra: Record<string, string> = {}): ApiState<T> =>
  useApi<T>(`${BASE}${route}`, { project, ...extra }, tick);

const url = (route: string, project?: string) => withQuery(`${BASE}${route}`, { project });
const hookBody = (h: HookRow) => ({ scope: h.scope, event: h.event, group: h.group, index: h.index, confirm: true });

/** PATCH one editable key (`null` deletes it) in one scope's file. */
export const patchSetting = (project: string | undefined, scope: WritableScope, key: string, value: unknown, etag: string) =>
  sendJson<SettingsView>("PATCH", url("/settings", project), { scope, key, value }, etag);

/** Sets (or with `null` removes) one write-only env value; the answer never carries the value. */
export const patchEnv = (project: string | undefined, scope: WritableScope, name: string, value: string | null, confirm: boolean, etag: string) =>
  sendJson<{ changed: boolean }>("PATCH", url("/settings/env", project), { scope, name, value, ...(confirm ? { confirm: true } : {}) }, etag);

/** Removes one hook entry; needs the etag of the file it lives in. */
export const removeHook = (project: string | undefined, h: HookRow, etag: string) =>
  sendJson<HookRow[]>("DELETE", url("/hooks", project), hookBody(h), etag);

/** The etag a write to `scope` must send: the file the server writes, never a read-only legacy copy listed first. */
export const etagForScope = (view: SettingsView, scope: WritableScope): string => view.writableEtags?.[scope] ?? "none";

/** "Nothing changed" text for a PATCH whose target file kept its etag; null when the write changed the file. */
export function noOpText(before: SettingsView, after: SettingsView, scope: WritableScope, key: string): string | null {
  if (etagForScope(before, scope) !== etagForScope(after, scope)) return null;
  const from = after.effective.find((k) => k.key === key)?.source;
  return from ? `Nothing changed — the value comes from ${from}` : "Nothing changed";
}

/** Skill on/off in local settings (project chosen) or user settings, with the etag `/skills` sends for that same file. */
export async function setSkill(project: string | undefined, name: string, on: boolean): Promise<MdEntry[]> {
  const scope: WritableScope = project ? "local" : "user";
  const path = url("/skills", project);
  const res = await fetch(path);
  if (!res.ok) throw new Error(`GET ${path} failed (${res.status}): ${res.statusText}`);
  return sendJson<MdEntry[]>("PUT", url("/skills/override", project), { scope, name, value: on ? "on" : "off" }, res.headers.get("etag") ?? "none");
}

/** Approves or rejects a project `.mcp.json` server. */
export const setMcpServer = (project: string | undefined, name: string, enabled: boolean, etag: string) =>
  sendJson<McpView>("PUT", url("/mcp/project-server", project), { name, enabled }, etag);

/** Runs a plugin CLI verb; `message` is the CLI's one-line answer. */
export const pluginAction = (project: string | undefined, body: PluginAction) =>
  sendJson<{ outcome: string; message: string }>("POST", url("/plugins/action", project), body, ANY);

/** Re-lists plugins past the server's 60 s cache (spawns `claude plugin list`). */
export const refreshPlugins = (project: string | undefined) => sendJson<unknown>("POST", url("/plugins/refresh", project), {}, ANY);

/** Updates one known marketplace through the CLI. */
export const updateMarketplace = (project: string | undefined, name: string) =>
  sendJson<{ outcome: string; message: string }>("POST", url("/plugins/marketplace", project), { name, action: "update" }, ANY);

/** Saves a CLAUDE.md the server marked editable. */
export const saveMemory = (project: string | undefined, id: string, text: string, etag: string) =>
  sendJson<FileView>("PUT", url("/memory", project), { id, text }, etag);

/** Saves a user or project skill, command or rule the server marked editable. */
export const saveFile = (project: string | undefined, id: string, text: string, etag: string) =>
  sendJson<FileView>("PUT", url("/file", project), { id, text }, etag);

/** Creates a skill or command from the server's template; a new file has no etag to match. */
export const newMdFile = (project: string | undefined, kind: "skill" | "command", scope: "user" | "project", name: string) =>
  sendJson<{ id: string }>("POST", url("/skills/new", project), { kind, scope, name }, ANY);

/** Loads one file for the side panel or editor. */
export const loadFile = (project: string | undefined, id: string) => getJson<FileView>(`${BASE}/file`, { project, id });

/** Write state for a tab: which action is pending, the last notice, and a `run` that maps failures. Success reloads the tab. */
export function useClaudeWrite(reload: () => void) {
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string; reload: boolean } | null>(null);
  const run = async (key: string, fn: () => Promise<string | void>): Promise<boolean> => {
    setPending(key);
    try {
      const text = await fn();
      setNotice(text ? { tone: "success", text, reload: false } : null);
      reload();
      return true;
    } catch (err) {
      setNotice({ tone: "danger", ...claudeError(err) });
      return false;
    } finally {
      setPending(null);
    }
  };
  return { pending, notice, run, clear: () => setNotice(null) };
}

/** Undo of a save: writes `previous` back, sending the etag the save response returned (so a change made on disk meanwhile gives a 412). */
export const undoSave = (save: typeof saveMemory, project: string | undefined, id: string, previous: string, saved: Pick<FileView, "etag">) =>
  save(project, id, previous, saved.etag);
