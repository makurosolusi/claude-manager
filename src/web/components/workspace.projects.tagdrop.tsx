import type { CSSProperties } from "react";
import { setGroup, type Edit } from "@/lib/workspace.sidebar.ops.ts";

// The tag side of the Workspace board (workspace.board.tsx): the column "+" assigns a project through the same edit as
// "Move to group…" (setGroup), and a tag's background colour. Where a dragged card lands is planMove (workspace.board.ts).

/** Soft tag background as an inline custom property, so light and dark each pick their own strength in CSS. */
export const bgStyle = (bg: string | undefined): CSSProperties | undefined => (bg ? ({ "--tag-bg": bg } as CSSProperties) : undefined);
/** Class that paints `--tag-bg` as a tint that reads in both themes. */
export const BG_CLASS = "bg-[color-mix(in_srgb,var(--tag-bg)_60%,transparent)] dark:bg-[color-mix(in_srgb,var(--tag-bg)_22%,transparent)]";

/** What the column "+" does: moves the project into the tag (null = Untagged) through the existing assign edit. */
export function dropOnTag(apply: (edit: Edit) => void, project: string, group: string | null): void {
  apply(setGroup(project, group));
}
