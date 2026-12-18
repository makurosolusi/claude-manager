import type { CSSProperties } from "react";
import { pinProject } from "@/lib/workspace.board.ts";
import { setGroup, type Edit } from "@/lib/workspace.sidebar.ops.ts";

// What a drop on the Workspace board does (the board itself is workspace.board.tsx): a drop on a tag column assigns the
// project through the same edit as "Move to group…" (setGroup); a drop on the Pinned strip pins it and keeps its tag.

/** Soft tag background as an inline custom property, so light and dark each pick their own strength in CSS. */
export const bgStyle = (bg: string | undefined): CSSProperties | undefined => (bg ? ({ "--tag-bg": bg } as CSSProperties) : undefined);
/** Class that paints `--tag-bg` as a tint that reads in both themes. */
export const BG_CLASS = "bg-[color-mix(in_srgb,var(--tag-bg)_60%,transparent)] dark:bg-[color-mix(in_srgb,var(--tag-bg)_22%,transparent)]";

/** What a drop on a tag column does: moves the project into the tag (null = Untagged) through the existing assign edit. */
export function dropOnTag(apply: (edit: Edit) => void, project: string, group: string | null): void {
  apply(setGroup(project, group));
}

/** What a drop on the Pinned strip does: pins the project, its tag unchanged. */
export function dropOnPinned(apply: (edit: Edit) => void, project: string): void {
  apply(pinProject(project));
}
