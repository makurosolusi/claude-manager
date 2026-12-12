import type { Claim, ReportStatus } from "./verify.types.ts";

// What a worker's final report claims, by fixed regexes (plan §4, critic item 23: no `command` kind). Pure text in,
// claims out; whether the transcript backs them is verify.match.ts.

const STATUS_RE = /^\s*STATUS:\s*(DONE|PARTIAL|BLOCKED|FAILED)\b/m;
const TESTS_RE = [/\b(?:tests?|suite|specs?)\b[^.\n]{0,40}\b(?:pass(?:ed|es|ing)?|green)\b/i, /\b\d+\s+pass(?:ed)?\b[^\n]{0,30}\b0\s+fail/i];
const CHECK_RE = /\b(build|tsc|typecheck|type-check|lint)\b[^.\n]{0,30}?\b(?:pass\w*|clean|ok|succeed\w*|green|0 errors)\b/gi;
const FIXED_RE = /\bfix(?:ed|es)?\b/i;
const COMMIT_RE = /\b(?:commit(?:ted)?|merged)\b[^\n]{0,40}?\b([0-9a-f]{7,40})\b/gi;
/** Most commit claims kept (each costs one `git cat-file` at check time). */
export const COMMIT_CLAIMS_MAX = 3;
/** Longest claim text kept, in characters. */
const CLAIM_TEXT_MAX = 80;

/** The report's `STATUS:` line, or null when it has none (a shape violation). */
export function parseStatus(report: string): ReportStatus | null {
  return (STATUS_RE.exec(report)?.[1] as ReportStatus | undefined) ?? null;
}

const checkKind = (word: string): Claim["kind"] => {
  const w = word.toLowerCase();
  return w === "build" ? "build" : w === "lint" ? "lint" : "typecheck";
};
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, CLAIM_TEXT_MAX);

/** The claims in a report, at most one per kind except commits (one per hash, up to COMMIT_CLAIMS_MAX). */
export function extractClaims(report: string): Claim[] {
  const out: Claim[] = [];
  const tests = TESTS_RE.map((re) => re.exec(report)).find(Boolean);
  if (tests) out.push({ kind: "tests", text: short(tests[0]) });
  const seen = new Set<string>();
  for (const m of report.matchAll(CHECK_RE)) {
    const kind = checkKind(m[1]!);
    if (seen.has(kind)) continue;
    seen.add(kind);
    out.push({ kind, text: short(m[0]) });
  }
  const fixed = parseStatus(report) === "DONE" ? FIXED_RE.exec(report) : null;
  if (fixed) out.push({ kind: "fixed", text: short(report.slice(fixed.index, fixed.index + 60).split("\n")[0]!) });
  const hashes = new Set<string>();
  for (const m of report.matchAll(COMMIT_RE)) {
    const h = m[1]!.toLowerCase();
    if (hashes.has(h) || hashes.size >= COMMIT_CLAIMS_MAX) continue;
    hashes.add(h);
    out.push({ kind: "commit", text: short(m[0]), ref: h });
  }
  return out;
}
