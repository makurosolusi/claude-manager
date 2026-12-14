import { ManagersApiError, rename, whyOf } from "./managers.client.ts";
import { setManagerModel } from "./smart.client.ts";
import { sendWorkspaceMessage, setPermissionMode, startChat, type PermissionMode } from "./workspace.client.ts";
import type { AgentKey } from "./workspace.model.ts";

// The first message of a new Workspace chat: start the chat as the resolved agent, then model, mode, message and title.
// Apart from the screen so the failure rules (keep the agent, retry with it, plain Claude only on a click) are tested.

/** Longest chat title taken from the first message (the host accepts 60). */
export const TITLE_MAX = 60;

export interface FirstMessage { text: string; images: { id: string }[]; model?: string; mode: PermissionMode | null }
export interface StartDeps { startChat: typeof startChat; setManagerModel: typeof setManagerModel; setPermissionMode: typeof setPermissionMode; send: typeof sendWorkspaceMessage; rename: typeof rename }
const LIVE: StartDeps = { startChat, setManagerModel, setPermissionMode, send: sendWorkspaceMessage, rename };

/** Why the first message did not go out. `key` is the agent that was asked for; `started`: the chat itself was created. */
export interface StartFailure { detail: string; code?: string; down?: { stoppedByOwner: boolean }; key: AgentKey; started: boolean }

/** Starts the chat as `key` and sends the first message; never throws. A failed rename only leaves "New chat" in the rail. */
export async function startFirstChat(rootId: string, key: AgentKey, msg: FirstMessage, d: StartDeps = LIVE): Promise<{ ok: true; id: string } | { ok: false; failure: StartFailure }> {
  let started = false;
  try {
    const m = await d.startChat(rootId, key);
    started = true;
    if (msg.model) await d.setManagerModel(m.id, msg.model);
    if (msg.mode) await d.setPermissionMode(m.id, msg.mode);
    await d.send(m.id, msg.text, msg.images);
    const title = msg.text.trim().replace(/\s+/g, " ").slice(0, TITLE_MAX);
    if (title) await d.rename(m.id, title).catch((e: unknown) => console.warn(`chat title not set: ${whyOf(e)}`));
    return { ok: true, id: m.id };
  } catch (e) {
    const down = e instanceof ManagersApiError && e.startHost ? { stoppedByOwner: e.stoppedByOwner } : undefined;
    return { ok: false, failure: { detail: whyOf(e), code: e instanceof ManagersApiError ? e.code : undefined, down, key, started } };
  }
}

/**
 * What a failure card offers: Retry with the same agent, and, when a team could not start, "plain Claude instead" for this one
 * message. Nothing runs until clicked, and neither saves a pick: the project's next new chat still resolves as before.
 */
export function failureActions(f: StartFailure, rerun: (key: AgentKey) => void): { retry: () => void; plain?: () => void } {
  return { retry: () => rerun(f.key), ...(f.key !== "claude" && !f.started ? { plain: () => rerun("claude") } : {}) };
}
