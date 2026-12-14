// Pure part of scripts/check.changes.ts: does a branch that changes what users get carry a changelog fragment? No I/O here.
import { CHANGES_DIR, FRAGMENT_RE } from "../src/whatsnew/whatsnew.fragment.ts";

/** The commit trailer that marks a branch as internal only (no user-facing change, so no fragment). */
export const NO_CHANGELOG_TRAILER = /^Changelog:\s*none\s*$/im;

const isUserFacing = (f: string) => f.startsWith("src/") && !/\.test\.[^/]+$/.test(f);
const isFragment = (f: string) => f.startsWith(`${CHANGES_DIR}/`) && FRAGMENT_RE.test(f.slice(CHANGES_DIR.length + 1));

/**
 * Why the branch needs a fragment, or null when it is fine. `files` are the paths the branch adds or changes (not deletes);
 * it passes with a `changes/*.md` fragment, a CHANGELOG.md edit, a `Changelog: none` trailer, or no change under src/.
 */
export function needsFragment(files: readonly string[], commitMsgs: readonly string[]): string | null {
  const facing = files.filter(isUserFacing);
  if (!facing.length) return null;
  if (files.some((f) => isFragment(f) || f === "CHANGELOG.md")) return null;
  if (commitMsgs.some((m) => NO_CHANGELOG_TRAILER.test(m))) return null;
  const shown = facing.slice(0, 3).join(", ") + (facing.length > 3 ? ` and ${facing.length - 3} more` : "");
  return `This branch changes ${shown} but adds no changelog fragment. Add changes/<slug>.<new|improved|fixed|breaking>.md ` +
    "with one line in plain user words (docs/whatsnew.md), or, for an internal-only change, a commit with the trailer `Changelog: none`.";
}
