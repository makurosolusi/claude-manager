import type { Claim, ReportStatus } from "./verify.types.ts";

// What a worker's final report claims, by fixed regexes (plan §4, critic item 23: no `command` kind). Pure text in,
// claims out; whether the transcript backs them is verify.match.ts.

const STATUS_RE = /^\s*STATUS:\s*(DONE|PARTIAL|BLOCKED|FAILED)\b/m;
const TESTS_RE = [/\b(?:tests?|suite|specs?)\b[^.\n]{0,40}?\b(?:pass(?:ed|es|ing)?|green)\b/gi, /\b\d+\s+pass(?:ed)?\b[^\n]{0,30}\b0\s+fail/gi];
/** A negation or a non-zero failure count next to a tests claim makes it no claim ("did not pass", "12 pass, 3 fail"). */
const NEGATED_RE = /\b(?:not|never|didn['’]?t|doesn['’]?t|don['’]?t|isn['’]?t|aren['’]?t|cannot|can['’]?t|won['’]?t|tidak|belum|gagal)\b|\b[1-9]\d*\s+fail/i;
/** Characters around a tests claim searched for a negation or a count. */
const NEAR = 20;
/** A test count in a claim: "12 tests pass", "all 12 passed". */
const COUNT_RE = /\b(\d+)\s+(?:(?:unit|e2e|new)\s+)?(?:(?:tests?|specs?)\s+)?pass(?:ed|es|ing)?\b/i;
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

/** The claim with up to NEAR characters on each side, within its own sentence. */
function near(text: string, at: number, len: number): string {
  const before = text.slice(Math.max(0, at - NEAR), at).split(/[.!?;\n]/).at(-1)!;
  const after = text.slice(at + len, at + len + NEAR).split(/[.!?;\n]/)[0]!;
  return `${before}${text.slice(at, at + len)}${after}`;
}

/** The claims in a report, at most one per kind except commits (one per hash, up to COMMIT_CLAIMS_MAX). A tests claim's `ref` is the test count it names, if any. */
export function extractClaims(report: string): Claim[] {
  const out: Claim[] = [];
  const tests = TESTS_RE.flatMap((re) => [...report.matchAll(re)]).find((m) => !NEGATED_RE.test(near(report, m.index, m[0].length)));
  if (tests) {
    const count = COUNT_RE.exec(report.slice(Math.max(0, tests.index - NEAR), tests.index + tests[0].length))?.[1];
    out.push({ kind: "tests", text: short(tests[0]), ...(count ? { ref: count } : {}) });
  }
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
