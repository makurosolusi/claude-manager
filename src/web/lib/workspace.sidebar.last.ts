import { LIMITS } from "../../server/workspace.sidebar.types.ts";
import type { ChatLine } from "./workspace.sidebar.model.ts";

// The chat a project header opens: the one last open in that project, else its top chat; none only when the project has no chat.

/** The chat id a click on a project header selects, or undefined when the project has no chat (a new chat then opens). */
export function chatToOpen(chats: readonly Pick<ChatLine, "id">[], last: string | undefined): string | undefined {
  return (last && chats.find((c) => c.id === last)?.id) || chats[0]?.id;
}

/** `last` with `chat` remembered for `project`; the project becomes the newest entry, so the oldest fall off past the cap. Same object when nothing changes. */
export function rememberChat(last: Readonly<Record<string, string>>, project: string, chat: string): Record<string, string> {
  if (last[project] === chat) return last as Record<string, string>;
  const { [project]: _old, ...rest } = last;
  return Object.fromEntries(Object.entries({ ...rest, [project]: chat }).slice(-LIMITS.orderedProjects));
}
