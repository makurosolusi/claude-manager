import type { ReactNode } from "react";
import { WorkspaceBoard } from "@/components/workspace.board.tsx";
import { dropOnPinned, dropOnTag, pinUndo, tagUndo } from "@/components/workspace.projects.tagdrop.tsx";
import { waitingHref } from "@/lib/chat.next.ts";
import { jumpToNeed } from "@/lib/needs.jump.ts";
import type { BoardAct, BoardFeed } from "@/lib/workspace.board.status.ts";
import type { Edit } from "@/lib/workspace.sidebar.ops.ts";
import { buildSidebar, NO_FILTERS, type ModelInput, type ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ untagged: "Untagged" }, { untagged: "Tanpa tag" });

// The Workspace board as the projects pane opens it: every project (the sidebar's search and filters stay the sidebar's),
// drops that can be undone, and a card's button that lands on the thing that waits.

interface Props {
  input: ModelInput; feed: BoardFeed; apply: (edit: Edit) => void; selected: string | undefined; editable: boolean;
  view: "status" | "tag"; onView: (view: "status" | "tag") => void;
  onClose: () => void; onNavigate: () => void; onOpen: (project: string) => void;
  onUndoable: (text: string, edit: Edit) => void; notice: ReactNode;
  onMenu: (at: { x: number; y: number }, node: ProjectNode) => void; onAddProject?: () => void;
}

export function ProjectsBoard({ input, apply, onUndoable, onNavigate, ...p }: Props) {
  const { doc } = input;
  const projects = buildSidebar({ ...input, query: "", filters: NO_FILTERS }).flat;
  const onTag = (project: string, group: string | null) => {
    if ((doc.member[project] ?? null) === group) return;
    const u = tagUndo(doc, project, group, SAY().untagged);
    dropOnTag(apply, project, group);
    onUndoable(u.text, u.edit);
  };
  const onPin = (project: string) => {
    if (doc.pins.includes(project)) return;
    const u = pinUndo(project, false);
    dropOnPinned(apply, project);
    onUndoable(u.text, u.edit);
  };
  const onAct = (act: BoardAct) => {
    location.hash = waitingHref(act.chat);
    if (act.need) jumpToNeed(act.need);
    p.onClose();
    onNavigate();
  };
  return <WorkspaceBoard {...p} tags={doc.groups} projects={projects} now={input.now} onTag={onTag} onPin={onPin} onAct={onAct} />;
}
