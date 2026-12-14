import type { NoteCategory } from "./whatsnew.types.ts";

// Changelog fragments: each branch adds `changes/<slug>.<category>.md` holding one user-facing line (docs/whatsnew.md).
// New files never conflict on merge; scripts/release.ts folds them into CHANGELOG.md at release and deletes them.

/** The folder fragments live in, relative to the repository root. */
export const CHANGES_DIR = "changes";
/** The fragment file name: `<slug>.<category>.md`, slug of 3-60 lowercase letters, digits or dashes. */
export const FRAGMENT_RE = /^([a-z0-9-]{3,60})\.(new|improved|fixed|breaking)\.md$/;
/** Every category, in the order the notes list them. */
export const CATEGORIES: readonly NoteCategory[] = ["new", "improved", "fixed", "breaking"];
/** The CHANGELOG heading a folded fragment goes under; breaking lines also get a `**Breaking:**` prefix. */
export const CATEGORY_HEADING: Record<NoteCategory, string> = { new: "Added", improved: "Changed", fixed: "Fixed", breaking: "Changed" };
/** The marker that pins an item as one of a release's highlights. */
export const HIGHLIGHT_MARK = "<!-- highlight -->";

/** A fragment file as read from disk. */
export interface Fragment { name: string; text: string }

/** The fragment's category from its file name; null when the name is not a fragment (e.g. README.md). */
export function fragmentCategory(name: string): NoteCategory | null {
  return (FRAGMENT_RE.exec(name)?.[2] as NoteCategory | undefined) ?? null;
}

/** The fragment's one line; throws naming the file when it is empty or has more than one non-empty line. */
export function fragmentLine(f: Fragment): string {
  const lines = f.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length !== 1) throw new Error(`${CHANGES_DIR}/${f.name}: a fragment holds exactly one non-empty line, found ${lines.length}`);
  return lines[0]!.replace(/^- /, "");
}
