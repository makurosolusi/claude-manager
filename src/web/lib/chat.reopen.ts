// Reopens a past chat from a link (Locate on the Machine page, "Locate its chat" after a Restore) the way the sidebar does:
// the chat is continued as a Workspace chat (runContinue, resume first), then the page opens it.
import { words } from "../../lang/lang.ts";
import type { SessionDetailFull } from "../../server/session.detail.types.ts";
import { getJson, isNotFound } from "./api.client.ts";
import { runContinue, type ContinueOutcome } from "./continue.session.ts";
import type { PastChat } from "./workspace.use.ts";

const SAY = words(
  { gone: "This chat is no longer on this computer.", read: (id: string, why: string) => `Could not read chat ${id}: ${why}`, reopen: (why: string) => `Could not reopen that chat: ${why}` },
  { gone: "Chat ini sudah tidak ada di komputer ini.", read: (id, why) => `Tidak bisa membaca chat ${id}: ${why}`, reopen: (why) => `Tidak bisa membuka lagi chat itu: ${why}` },
);
/** What the page says when the chat's history is gone from this computer. */
export const chatGone = (): string => SAY().gone;
/** Agent of a session recorded without one: a plain Claude chat (the history route's PLAIN_AGENT). */
const PLAIN = "claude";

/** The link parameter that asks the Workspace page to reopen its `chat` when it is not open. */
export const REOPEN_PARAM = { reopen: "1" } as const;
export const wantsReopen = (params: URLSearchParams): boolean => params.get("reopen") === "1";

export type ReopenResult = { ok: true; root: string | null; id: string } | { ok: false; gone: boolean; why: string };

export interface ReopenDeps {
  detail: (id: string) => Promise<SessionDetailFull>;
  run: (o: PastChat) => Promise<ContinueOutcome>;
}
const DEPS: ReopenDeps = { detail: (id) => getJson(`/api/sessions/${encodeURIComponent(id)}`), run: (o) => runContinue(o) };

/** The chat as the sidebar lists a past one (workspace.use.ts `asPast`), from its recorded session. */
export const pastChatOf = (s: SessionDetailFull["session"]): PastChat =>
  ({ sessionId: s.id, title: s.title ?? "", cwd: s.project_cwd, lastTs: s.last_ts, agent: s.main_agent || PLAIN, continueOptions: ["resume", "fork"], workspace: true });

/** Continues session `sessionId` as a Workspace chat: its project and new chat id, or why not (`gone` when no record is left). */
export async function reopenChat(sessionId: string, d: ReopenDeps = DEPS): Promise<ReopenResult> {
  let detail: SessionDetailFull;
  try {
    detail = await d.detail(sessionId);
  } catch (err) {
    if (isNotFound(err)) return { ok: false, gone: true, why: chatGone() };
    return { ok: false, gone: false, why: SAY().read(sessionId, (err as Error).message) };
  }
  const r = await d.run(pastChatOf(detail.session));
  return r.ok ? { ok: true, root: detail.session.project_cwd, id: r.id } : { ok: false, gone: false, why: SAY().reopen(r.fail.text) };
}
