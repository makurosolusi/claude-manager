import { MANAGER_EXISTS, type ExistingManager } from "../../managers/manager.live.ts";
import { ManagersApiError, rename, whyOf } from "./managers.client.ts";
import { handDraft, type HandedDraft } from "./workspace.draft.ts";
import { setManagerEffort, setManagerModel, type EffortLevel } from "./smart.client.ts";
import { sendWorkspaceMessage, setPermissionMode, startChat, type PermissionMode } from "./workspace.client.ts";
import type { AgentKey } from "./workspace.model.ts";

// The first message of a new Workspace chat: start the chat as the resolved agent, then model, effort, mode, message and title.
// Apart from the screen so the failure rules (keep the agent, retry with it, plain Claude only on a click) are tested.

/** Longest first message saved as the chat's name (the host accepts 60); a longer one is never cut. */
export const TITLE_MAX = 60;

/** `confirmNew`: the owner chose "Start another manager anyway" next to the project's live manager. */
export interface FirstMessage { text: string; images: { id: string }[]; model?: string; effort?: EffortLevel; mode: PermissionMode | null; /** "Don't ask" for this first task only. */ taskOnly?: boolean; confirmNew?: boolean }
export interface StartDeps { startChat: typeof startChat; setManagerModel: typeof setManagerModel; setManagerEffort: typeof setManagerEffort; setPermissionMode: typeof setPermissionMode; send: typeof sendWorkspaceMessage; rename: typeof rename }
const LIVE: StartDeps = { startChat, setManagerModel, setManagerEffort, setPermissionMode, send: sendWorkspaceMessage, rename };

/** Why the first message did not go out. `key` is the agent that was asked for; `started`: the chat itself was created; `existing`: the project's live manager the start was refused for. */
export interface StartFailure { detail: string; code?: string; down?: { stoppedByOwner: boolean }; key: AgentKey; started: boolean; existing?: ExistingManager }

/** Starts the chat as `key` and sends the first message; never throws. A failed rename only leaves "New chat" in the rail. */
export async function startFirstChat(rootId: string, key: AgentKey, msg: FirstMessage, d: StartDeps = LIVE): Promise<{ ok: true; id: string } | { ok: false; failure: StartFailure }> {
  let started = false;
  try {
    const m = await d.startChat(rootId, key, msg.confirmNew === true);
    started = true;
    if (msg.model) await d.setManagerModel(m.id, msg.model);
    // A level that cannot be set never holds the message back: the chat then runs on Claude's usual one.
    if (msg.effort) await d.setManagerEffort(m.id, msg.effort).catch((e: unknown) => console.warn(`effort of chat ${m.id} not set: ${whyOf(e)}`));
    if (msg.mode) await d.setPermissionMode(m.id, msg.mode);
    if (msg.taskOnly) await d.setPermissionMode(m.id, "bypassPermissions", true);
    await d.send(m.id, msg.text, msg.images);
    // Only a message that fits whole becomes the name; a longer one is left to the host's own title (prompt text with "…", or folder · day).
    const title = msg.text.trim().replace(/\s+/g, " ");
    if (title && title.length <= TITLE_MAX) await d.rename(m.id, title).catch((e: unknown) => console.warn(`chat title not set: ${whyOf(e)}`));
    return { ok: true, id: m.id };
  } catch (e) {
    const down = e instanceof ManagersApiError && e.startHost ? { stoppedByOwner: e.stoppedByOwner } : undefined;
    const existing = e instanceof ManagersApiError && e.code === MANAGER_EXISTS ? e.existing : undefined;
    return { ok: false, failure: { detail: whyOf(e), code: e instanceof ManagersApiError ? e.code : undefined, down, key, started, ...(existing ? { existing } : {}) } };
  }
}

/**
 * What the "already running" confirm does: Open hands the unsent message (text and images) to the live manager's chat as a
 * draft, goes there and starts nothing; Start another reruns once with consent.
 */
export function existingActions(existing: ExistingManager, draft: HandedDraft, open: (id: string) => void, rerun: (confirmNew: true) => void): { open: () => void; another: () => void } {
  return { open: () => { handDraft(existing.id, draft); open(existing.id); }, another: () => rerun(true) };
}

/**
 * What a failure card offers: Retry with the same agent, and, when a team could not start, "plain Claude instead" for this one
 * message. Nothing runs until clicked, and neither saves a pick: the project's next new chat still resolves as before.
 */
export function failureActions(f: StartFailure, rerun: (key: AgentKey) => void): { retry: () => void; plain?: () => void } {
  return { retry: () => rerun(f.key), ...(f.key !== "claude" && !f.started ? { plain: () => rerun("claude") } : {}) };
}
