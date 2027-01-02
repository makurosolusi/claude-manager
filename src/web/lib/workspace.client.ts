import type { AttachmentRef } from "../../attachments/attachments.types.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { PermissionMode } from "../../policy/policy.types.ts";
import { refLine } from "../../tasks/reply.line.ts";
import { call } from "./managers.client.ts";
import { noteSent, noteWritten } from "./voice.called.ts";
import { earMuted } from "./wake.reads.ts";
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

/** Who wrote a message: his keys (false), his voice (true), or his voice after a call ("called", T-2760), whose answer is read aloud. */
export type Spoken = boolean | "called";

/** Sends a chat message with optional image attachments (their staged ids from the upload route; the messages route takes bare id strings) under a fresh uuid; resolves with the uuid and the stored images' refs. `now`: the host interrupts the running turn first. */
export async function sendWorkspaceMessage(id: string, text: string, attachments?: { id: string }[], now = false, question = false, uuid: string = crypto.randomUUID(), dictated: Spoken = false, context?: string, named = false): Promise<{ uuid: string; images?: AttachmentRef[] }> {
  // `uuid`: a caller that may have to ask again keeps it, so the host answers the second ask from the first send.
  // `question`: the owner is only asking, so the host does not put the message in the task inbox.
  // `dictated`: the text came from the chat mic, which does not change spoken replies; a call asks for its answer aloud.
  // `context` (T-857): what the owner points at (companion.focus.ts focusLine), sent as a trailing bracketed line of the message.
  // `named`: the ref line, last of all, under the uuid it is sent with.
  const body = (context ? `${text}\n\n[${context}]` : text) + (named ? refLine(uuid) : "");
  const aloud = dictated === "called" && !earMuted(); // he switched the speaker off: a call brings no voice back
  noteWritten(id, aloud); // before the send: its answer may come at once
  const r = await call<{ images?: AttachmentRef[] }>("POST", `/api/managers/${enc(id)}/messages`, { text: body, uuid, ...(attachments?.length ? { attachments: attachments.map((a) => a.id) } : {}), ...(now ? { now } : {}), ...(question ? { question } : {}), ...(dictated ? { dictated: true } : {}), ...(aloud ? { aloud } : {}) });
  noteSent(id, text);
  return { uuid, ...(r?.images?.length ? { images: r.images } : {}) };
}

/** Answer of the permission-mode route: `live` = the running Claude took it, `next-start` = kept for the next start. */
export interface ModeResult { manager?: ManagerRecord; applied?: "live" | "next-start"; reason?: string }

/** Sets the chat's permission mode; a live refusal (e.g. bypass disabled by settings) is a 409 with Claude Code's reason. */
/** Bypass is sent with `confirm: true`: the Mode chip only offers it after its own confirm (or when the chat already runs in it). */
export const setPermissionMode = (id: string, mode: PermissionMode, /** Bypass for the current task only. */ task = false) =>
  call<ModeResult>("POST", `/api/managers/${enc(id)}/permission-mode`, { mode, ...(mode === "bypassPermissions" ? { confirm: true } : {}), ...(task ? { task } : {}) });

/** Starts a chat in a project folder as the chosen agent (required: no implicit plain Claude), without a first prompt. `separate`: without it the host hands back the project's pinned manager, so "New chat" would reopen the old conversation; `workspace`: the host pauses it after a short idle time. `confirmNew`: the owner chose another chat next to the project's live manager (else 409 manager-exists). */
export const startChat = (cwd: string, key: AgentKey, confirmNew = false) =>
  call<ManagerRecord>("POST", "/api/managers", { cwd, separate: true, workspace: true, ...startFields(key), ...(confirmNew ? { confirmNew: true } : {}) });
