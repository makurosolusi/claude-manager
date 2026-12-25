import { useContext } from "react";
import { Archive, MessagesSquare, PanelLeftClose, PanelLeftOpen, SquarePen } from "lucide-react";
import { AuthStatus } from "@/components/workspace.rail.auth.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { TasksToggle } from "@/components/tasks.toggle.tsx";
import { RequestsToggle } from "@/components/requests.toggle.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ChatsRailContext } from "@/lib/workspace.chats.rail.ts";
import { initials } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { compact: "Compact chats", show: "Show chats", chats: "Chats", chatsIn: (name: string) => `Chats in ${name}`, newChat: "New chat", archived: "Archived" },
  { compact: "Ringkaskan chat", show: "Tampilkan chat", chats: "Chat", chatsIn: (name) => `Chat di ${name}`, newChat: "Chat baru", archived: "Archive" },
);

/** Each entry is a 36 px square (44 px on phones), so nothing in the 52 px column can overlap or cut. */
export const COMPACT_ENTRY = "inline-flex size-9 flex-none items-center justify-center rounded-md hover:bg-accent focus-ring max-sm:size-11";

interface Props {
  /** The open project; absent: no project is open yet. */
  project?: { name: string; path?: string };
  /** The project's new chat (its Workspace hash). */
  newChatHref: string;
  archived: boolean;
  /** Archived has no icon-sized list: this opens it, and the column turns wide. */
  onArchived: () => void;
  onNavigate: () => void;
  auth?: Pick<Auth, "view" | "err">;
  onSignIn?: () => void;
}

/** In the wide chats column beside the collapsed strip: the button that makes the column compact. Absent while the projects pane is open. */
export function CompactToggle() {
  const { collapsed, toggle } = useContext(ChatsRailContext);
  return collapsed ? <IconButton label={SAY().compact} kbd="⌥L" aria-expanded onClick={toggle} className="size-8 max-sm:size-11"><PanelLeftClose aria-hidden className="size-4" /></IconButton> : null;
}

/**
 * The chats column as a 52 px rail beside the collapsed projects strip: the project chip where "Chats in <project>" was, a button
 * that makes the column wide again, New chat, and Archived, Tasks and the connection dot at the bottom. Names show in tooltips.
 */
export function CompactChats({ project, newChatHref, archived, onArchived, onNavigate, auth, onSignIn }: Props) {
  const { toggle } = useContext(ChatsRailContext);
  const t = SAY();
  return (
    <nav aria-label={t.chats} className="flex h-full min-h-0 w-full flex-col items-center gap-1 py-2 text-foreground">
      <IconButton label={t.show} kbd="⌥L" side="right" aria-expanded={false} onClick={toggle}><PanelLeftOpen aria-hidden className="size-4" /></IconButton>
      <Tooltip side="right" content={project ? <span className="flex flex-col"><span>{t.chatsIn(project.name)}</span>{project.path && <span className="text-muted-foreground">{project.path}</span>}</span> : t.chats}>
        <a href={newChatHref} onClick={onNavigate} aria-label={project ? t.chatsIn(project.name) : t.chats} className={`${COMPACT_ENTRY} bg-muted text-[11px] font-semibold text-muted-foreground`}>
          {project ? initials(project.name) : <MessagesSquare aria-hidden className="size-4" />}
        </a>
      </Tooltip>
      <Tooltip side="right" content={<span className="flex items-center gap-2">{t.newChat}<kbd className="font-sans text-muted-foreground">⌘⇧O</kbd></span>}>
        <a href={newChatHref} onClick={onNavigate} aria-label={t.newChat} aria-keyshortcuts="Meta+Shift+O" className={`${COMPACT_ENTRY} text-muted-foreground hover:text-foreground`}><SquarePen aria-hidden className="size-4" /></a>
      </Tooltip>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-end gap-1">
        <Tooltip side="right" content={t.archived}>
          <button type="button" aria-label={t.archived} aria-pressed={archived} onClick={() => { onArchived(); toggle(); }} className={`${COMPACT_ENTRY} text-muted-foreground hover:text-foreground aria-pressed:bg-tone-info-bg aria-pressed:text-tone-info-fg`}><Archive aria-hidden className="size-4" /></button>
        </Tooltip>
        <TasksToggle onNavigate={onNavigate} compact />
        <RequestsToggle onNavigate={onNavigate} compact />
        {auth && <AuthStatus auth={auth} onSignIn={onSignIn} compact />}
      </div>
    </nav>
  );
}
