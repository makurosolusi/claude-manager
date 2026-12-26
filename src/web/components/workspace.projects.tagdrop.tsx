import type { CSSProperties } from "react";
import { setGroup, togglePin, type Edit, type SidebarDoc } from "@/lib/workspace.sidebar.ops.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { moved: (name: string) => `Moved to ${name}.`, pinned: "Pinned.", unpinned: "Unpinned." },
  { moved: (name) => `Dipindah ke ${name}.`, pinned: "Disematkan.", unpinned: "Sematan dilepas." },
);

/** What the notice says after a move to `group`, and the edit that takes it back; `none` names "no tag". */
export const tagUndo = (doc: SidebarDoc, project: string, group: string | null, none: string) =>
  ({ text: SAY().moved(doc.groups.find((g) => g.id === group)?.name ?? none), edit: setGroup(project, doc.member[project] ?? null) });
/** The same for Pin and Unpin; `pinned` is how it was before. */
export const pinUndo = (project: string, pinned: boolean) => ({ text: pinned ? SAY().unpinned : SAY().pinned, edit: togglePin(project) });

// The tag pieces the Workspace board shares (the board itself is workspace.board.tsx): a tag column's "+" assigns a
// project through the same edit as "Move to group…" (setGroup). Drops are planned in workspace.board.ts (planMove).

/** Soft tag background as an inline custom property, so light and dark each pick their own strength in CSS. */
export const bgStyle = (bg: string | undefined): CSSProperties | undefined => (bg ? ({ "--tag-bg": bg } as CSSProperties) : undefined);
/** Class that paints `--tag-bg` as a tint that reads in both themes. */
export const BG_CLASS = "bg-[color-mix(in_srgb,var(--tag-bg)_60%,transparent)] dark:bg-[color-mix(in_srgb,var(--tag-bg)_22%,transparent)]";

/** What a column "+" does: moves the project into the tag (null = Untagged) through the existing assign edit. */
export function dropOnTag(apply: (edit: Edit) => void, project: string, group: string | null): void {
  apply(setGroup(project, group));
}
