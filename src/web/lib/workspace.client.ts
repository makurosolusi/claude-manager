import type { ManagerRecord } from "../../host/host.types.ts";
import type { PermissionMode } from "../../policy/policy.types.ts";
import { call } from "./managers.client.ts";
import { startFields, type AgentKey } from "./workspace.model.ts";

const enc = encodeURIComponent;

/** A project folder the Workspace may chat in (`GET /api/workspace/roots`). */
export interface WorkspaceRoot { id: string; name: string; path_display: string; /** A manager runs (or is pinned) in this folder. */ manager?: boolean; /** Set when the owner opened this folder with Open Folder; the page selects it. */ openedAt?: string; /** What the folder is; temp and missing ones go to "Temporary & removed". Absent = repo. */ kind?: "repo" | "worktree" | "temp" | "missing" }

/** Permission modes the mode chip offers: every Claude Code `--permission-mode`. */
export type { PermissionMode };

/** An uploaded file as a message refers to it. */
export interface Attached { id: string; name: string; /** Image: staged by id. Other files: the project-relative path the message mentions. */ path?: string }

/** Known project folders. `id` is what the managers API takes as `cwd` (masked when privacy is on). */
export async function listRoots(): Promise<WorkspaceRoot[]> {
  return (await call<{ roots: WorkspaceRoot[] }>("GET", "/api/workspace/roots")).roots;
}

export interface HistoryItem { sessionId: string; title: string; lastTs: string | null; agent: string }

/** One page of a project's past chats, newest first; `before` is the previous page's `next`. */
export async function listHistory(root: string, before?: string): Promise<{ items: HistoryItem[]; next: string | null }> {
  const q = new URLSearchParams({ root, ...(before ? { before } : {}) });
  return call("GET", `/api/workspace/history?${q}`);
}

/**
 * Sends a chat message with optional image attachments (their staged ids from the upload route; the messages route takes bare id strings)
 * under `uuid` (fresh by default). While a turn runs the host holds it (`queued`); `now` stops that turn first and sends this message next.
 */
export async function sendWorkspaceMessage(id: string, text: string, attachments?: { id: string }[], o: { uuid?: string; now?: boolean } = {}): Promise<{ uuid: string; queued: boolean }> {
  const uuid = o.uuid ?? crypto.randomUUID();
  const r = await call<{ queued?: boolean }>("POST", `/api/managers/${enc(id)}/messages`, { text, uuid, ...(attachments?.length ? { attachments: attachments.map((a) => a.id) } : {}), ...(o.now ? { now: true } : {}) });
  return { uuid, queued: r?.queued === true };
}

/** Edits (`text`) or cancels (`null`) a message the host still holds; 409 once the manager has read it. */
export const changeQueued = (id: string, uuid: string, text: string | null) =>
  call("POST", `/api/managers/${enc(id)}/queue`, text === null ? { op: "cancel", uuid } : { op: "edit", uuid, text });

/** Answer of the permission-mode route: `live` = the running Claude took it, `next-start` = kept for the next start. */
export interface ModeResult { manager?: ManagerRecord; applied?: "live" | "next-start"; reason?: string }

/** Sets the chat's permission mode; a live refusal (e.g. bypass disabled by settings) is a 409 with Claude Code's reason. */
/** Bypass is sent with `confirm: true`: the Mode chip only offers it after its own confirm (or when the chat already runs in it). */
export const setPermissionMode = (id: string, mode: PermissionMode) =>
  call<ModeResult>("POST", `/api/managers/${enc(id)}/permission-mode`, { mode, ...(mode === "bypassPermissions" ? { confirm: true } : {}) });

/** Starts a chat in a project folder as the chosen agent, without a first prompt. `separate`: without it the host hands back the project's pinned manager, so "New chat" would reopen the old conversation; `workspace`: the host pauses it after a short idle time. */
export const startChat = (cwd: string, key: AgentKey = "claude") => call<ManagerRecord>("POST", "/api/managers", { cwd, separate: true, workspace: true, ...startFields(key) });
