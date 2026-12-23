import { managerPersona } from "./bot.persona.ts";
import { isCentralRow } from "./central.ts";
import { isTeamAgent } from "./workspace.hero.ts";
import type { ChatLine, ProjectNode } from "./workspace.sidebar.model.ts";
import { markOf } from "./workspace.sidebar.words.ts";

// Which managers a project row names (face, name, state). A plain Claude chat has no name of its own; Central has its own row on top.

/** Lines of busy managers under a project before "+2 more". */
export const MANAGERS_SHOWN = 3;

/** A chat whose manager has a name; one without a call name (a terminal, an older host) goes by its nickname. */
export interface NamedChat { root: string; chat: ChatLine; name: string }

/** The managers of a row: its own, those of worktrees he hid and, while its worktrees are `folded`, theirs, so nobody at work is out of sight. */
export const managersOf = (n: ProjectNode, folded: boolean): NamedChat[] =>
  [n, ...n.hiddenNodes, ...(folded ? n.worktrees : [])].flatMap((p) => p.chats.flatMap((chat) => {
    const name = chat.call ?? (isTeamAgent(chat.agent) ? managerPersona(chat.agent!).nickname : "");
    return name && !isCentralRow({ agent: chat.agent }) ? [{ root: p.root.id, chat, name }] : [];
  }));

/** Works, waits for the owner or stopped with an error. */
export const isBusy = (m: NamedChat): boolean => markOf(m.chat.state) !== null;

/** Whose name stands in the row itself: the one that was active last, a busy one before the others. */
export const lastManager = (list: readonly NamedChat[]): NamedChat | undefined =>
  [...list].sort((a, b) => Number(isBusy(b)) - Number(isBusy(a)) || (b.chat.at ?? "").localeCompare(a.chat.at ?? ""))[0];
