import { normalizeCommand } from "./verify.testout.ts";
import type { Evidence, ReportRecord } from "./verify.types.ts";

// The manager's own release-side checks as a way to clear a report. Scoped: a green CI run or a preflight of some other
// work must not clear a report about unrelated work (the gate is a safety control).

const PREFLIGHT_RE = /\bpreflight\b/;
const CI_VIEW_RE = /\bgh\s+(?:run\s+(?:view|watch)|release\s+view)\b/;
/** Claims whose text is about CI or a release. */
const RELEASE_CLAIM_RE = /\b(?:ci|release[ds]?|workflow|pipeline|deploy(?:ed|ment)?|tag(?:ged)?)\b/i;
const RELEASER_ROLE = "releaser";

const ancestorOfHead = (cwd: string, commit: string): boolean =>
  !!cwd && Bun.spawnSync(["git", "-C", cwd, "merge-base", "--is-ancestor", commit, "HEAD"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;

/**
 * True when the passing command `e` clears `r`: `gh run view|watch` and `gh release view` only for a releaser's report or
 * one whose claims are about CI or the release; a preflight only when one of the report's commits is in the HEAD of the
 * report's checkout. `gh run list` never clears anything.
 */
export function releaseClears(r: ReportRecord, e: Evidence): boolean {
  const cmd = normalizeCommand(e.cmd);
  if (CI_VIEW_RE.test(cmd)) return r.role === RELEASER_ROLE || r.checks.some((c) => RELEASE_CLAIM_RE.test(c.claim.text));
  if (PREFLIGHT_RE.test(cmd)) return r.commits.some((c) => ancestorOfHead(r.cwd, c));
  return false;
}
