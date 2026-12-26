import { botName, CLAUDE_SPEAKER, managerPersona } from "./bot.persona.ts";
import { isCentralRow } from "./central.ts";
import { isTeamAgent } from "./workspace.hero.ts";
import type { ChatLine, ProjectNode, SidebarModel } from "./workspace.sidebar.model.ts";
import { inSight } from "./workspace.sidebar.others.ts";
import { markOf, MARKS } from "./workspace.sidebar.words.ts";

// Which managers a project row names (face, name, state). A plain Claude chat has no name of its own; Central has its own row on top.

/** Lines of busy managers under a project before "+2 more". */
export const MANAGERS_SHOWN = 3;

/** Who runs a chat, for its row: the call name with its animal, else (an earlier chat, a terminal, an older host) the manager's own name; plain Claude is "Claude". `role` draws the face where no animal is known. */
export interface RowWho { name: string; animal?: string; role: string }
export function whoOf(c: Pick<ChatLine, "agent" | "call" | "animal">): RowWho {
  const role = c.agent || CLAUDE_SPEAKER.role;
  return { role, name: c.call ?? (role === CLAUDE_SPEAKER.role ? CLAUDE_SPEAKER.nickname : isTeamAgent(role) ? managerPersona(role).nickname : botName(role)), animal: c.animal };
}

/** A chat whose manager has a name; one without a call name (a terminal, an older host) goes by its nickname. */
export interface NamedChat { root: string; chat: ChatLine; name: string }

/** The managers of a row: its own, those of worktrees he hid and, while its worktrees are `folded`, theirs, so nobody at work is out of sight. */
export const managersOf = (n: ProjectNode, folded: boolean): NamedChat[] =>
  [n, ...n.hiddenNodes, ...(folded ? n.worktrees : [])].flatMap((p) => p.chats.flatMap((chat) => {
    const name = chat.call ?? (isTeamAgent(chat.agent) ? managerPersona(chat.agent!).nickname : "");
    return name && !isCentralRow({ agent: chat.agent }) ? [{ root: p.root.id, chat, name }] : [];
  }));

/** Every manager of the project list, in the list's order (what is folded there too), each with the name its project has there. */
export const listedManagers = (m: SidebarModel): (NamedChat & { project: string })[] =>
  [...inSight(m, () => true, undefined), ...m.temp].flatMap((p) => managersOf(p, true).map((n) => ({ ...n, project: p.root.name })));

/** Who waits for the owner, then who stopped with an error, then who works: what needs him is never behind "+2 more". */
export const busyManagers = (list: readonly NamedChat[]): NamedChat[] => MARKS.flatMap((mark) => list.filter((m) => markOf(m.chat.state) === mark));

/** Whose name stands in the row itself while no line does: a busy one, else the one that was active last. */
export const lastManager = (list: readonly NamedChat[]): NamedChat | undefined =>
  busyManagers(list)[0] ?? [...list].sort((a, b) => (b.chat.at ?? "").localeCompare(a.chat.at ?? ""))[0];
