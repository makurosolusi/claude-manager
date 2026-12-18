import type { TraceEvent } from "../supervise/worker.trace.ts";
import { isTestCommand, normalizeCommand } from "./verify.testout.ts";
import type { Claim, ClaimCheck, Evidence } from "./verify.types.ts";

// Claims vs the worker's own transcript (plan §4 "Matching"): deterministic, no LLM. An unknown exit code or an
// unparsed summary is never a contradiction, only untraced.

export type CheckClass = "tests" | "build" | "typecheck" | "lint";
const CLASS_RE: Record<Exclude<CheckClass, "tests">, RegExp> = {
  typecheck: /\b(?:tsc|typecheck|type-check)\b/,
  build: /\bbuild\b/,
  lint: /\b(?:lint|eslint|biome)\b/,
};

/** True when the run belongs to the class: a test command (or any run whose output parsed as a test summary), or a check by name. */
export function inClass(e: Evidence, c: CheckClass): boolean {
  if (c === "tests") return !!e.tests || isTestCommand(e.cmd);
  return CLASS_RE[c].test(normalizeCommand(e.cmd));
}

const RELEASE_CHECK_RE = /\b(?:preflight|gh\s+run\s+(?:view|watch|list)|gh\s+release\s+view)\b/;

/** True for a command that checks the release itself: preflight, `gh run view|watch|list`, `gh release view`. */
export const isReleaseCheck = (e: Evidence): boolean => RELEASE_CHECK_RE.test(normalizeCommand(e.cmd));

/** A pipe, `||` or `;` in the command: its exit code may be another command's (`bun test | tail`, `tsc || true`). */
export const masksExit = (cmd: string): boolean => /\||;/.test(normalizeCommand(cmd));

/** A parsed test summary with no failure and at least one pass; without one, exit 0 from a command whose exit code is its own. */
export const passed = (e: Evidence): boolean =>
  e.exit === 0 && (e.tests ? e.tests.fail === 0 && e.tests.pass > 0 : !masksExit(e.cmd));
/** A known non-zero exit or a failed test. An unknown exit (interrupted, rejected) is not a failure. */
export const failed = (e: Evidence): boolean => (e.exit !== null && e.exit !== 0) || (!!e.tests && e.tests.fail > 0);

/** Every Bash call that got a result, in call order. */
export function evidenceOf(events: TraceEvent[]): Evidence[] {
  const results = new Map<string, Extract<TraceEvent, { kind: "result" }>>();
  for (const e of events) if (e.kind === "result") results.set(e.id, e);
  const out: Evidence[] = [];
  for (const e of events) {
    if (e.kind !== "call" || e.cmd === undefined) continue;
    const r = results.get(e.id);
    if (r) out.push({ toolUseId: e.id, cmd: e.cmd, exit: r.exit, seq: e.seq, ...(r.tests ? { tests: r.tests } : {}) });
  }
  return out;
}

/** Scratch and device paths a Bash write may touch without counting as an edit. */
const SCRATCH_WRITE = /^(?:\/dev\/|\/tmp\/|\/private\/tmp\/|\/var\/folders\/|\$\{?TMPDIR\b|&)/;
const unquote = (t: string) => t.replace(/^["']|["']$/g, "");

/** Files a Bash command writes: `>`/`>>` redirects, `tee [-a] <file>` and `sed -i … <file>`; scratch paths are left out. */
export function bashWrites(cmd: string): string[] {
  const out: string[] = [];
  for (const seg of cmd.split(/&&|\|\||[;|\n]/)) {
    for (const m of seg.matchAll(/(?:^|[^0-9&>=-])>>?\s*([^\s;&|<>]+)/g)) out.push(m[1]!);
    const words = seg.trim().split(/\s+/).map(unquote);
    if (words[0] === "tee") out.push(...words.slice(1).filter((w) => w && !w.startsWith("-")));
    if (words[0] === "sed" && words.some((w) => /^-i/.test(w) || w === "--in-place") && words.length > 2) out.push(words.at(-1)!);
  }
  return out.map(unquote).filter((p) => p && !SCRATCH_WRITE.test(p));
}

/** The edits: Edit, Write, MultiEdit and NotebookEdit calls, and files Bash writes (`bashWrites`), with the path each names. */
export const editsOf = (events: TraceEvent[]): { seq: number; path: string }[] =>
  events.flatMap((e) => {
    if (e.kind !== "call") return [];
    if (e.edit && e.path) return [{ seq: e.seq, path: e.path }];
    return e.cmd ? bashWrites(e.cmd).map((path) => ({ seq: e.seq, path })) : [];
  });

/** The distinct edited paths, in first-edit order. */
export const filesOf = (events: TraceEvent[]): string[] => [...new Set(editsOf(events).map((e) => e.path))];

const lastEditSeq = (events: TraceEvent[]) => Math.max(-1, ...editsOf(events).map((e) => e.seq));

function checkRun(claim: Claim, c: CheckClass, runs: Evidence[], lastEdit: number): ClaimCheck {
  const latest = runs.filter((e) => inClass(e, c)).at(-1);
  if (!latest) return { claim, verdict: "untraced", why: `no ${c} run` };
  if (latest.seq < lastEdit) return { claim, verdict: "untraced", evidence: latest, why: `no ${c} run after last edit` };
  if (passed(latest)) {
    const claimed = claim.ref === undefined ? NaN : Number(claim.ref);
    if (c === "tests" && latest.tests && Number.isFinite(claimed) && claimed !== latest.tests.pass) {
      return { claim, verdict: "untraced", evidence: latest, why: `claimed ${claimed} passing, ran ${latest.tests.pass}` };
    }
    return { claim, verdict: "verified", evidence: latest };
  }
  if (failed(latest)) {
    const why = latest.tests?.fail ? `${latest.tests.fail} failed` : `exit ${latest.exit}`;
    return { claim, verdict: "contradicted", evidence: latest, why: `last ${c} run: ${why}` };
  }
  const masked = latest.exit === 0 && !latest.tests && masksExit(latest.cmd);
  return { claim, verdict: "untraced", evidence: latest, why: masked ? "exit code masked by a pipe, || or ;" : `${c} result unknown` };
}

function checkFixed(claim: Claim, runs: Evidence[], lastEdit: number): ClaimCheck {
  if (lastEdit < 0) return { claim, verdict: "untraced", why: "no edit" };
  const ok = runs.find((e) => e.seq > lastEdit && passed(e) && (["tests", "build", "typecheck", "lint"] as const).some((c) => inClass(e, c)));
  return ok ? { claim, verdict: "verified", evidence: ok } : { claim, verdict: "untraced", why: "no passing check after last edit" };
}

function checkCommit(claim: Claim, events: TraceEvent[], commitExists: (hash: string) => boolean): ClaimCheck {
  const h = claim.ref ?? "";
  const seen = events.some((e) => (e.kind === "result" && e.text.includes(h)) || (e.kind === "call" && !!e.cmd?.includes(h)));
  if (!seen) return { claim, verdict: "untraced", why: "hash not in transcript" };
  // Not found in this repo is untraced, not contradicted: the worker may have committed in another checkout.
  return commitExists(h) ? { claim, verdict: "verified" } : { claim, verdict: "untraced", why: "commit not in repo" };
}

/** Each claim checked against the transcript. `commitExists` answers `git cat-file -e <h>^{commit}` (the caller bounds it). */
export function checkClaims(claims: Claim[], events: TraceEvent[], commitExists: (hash: string) => boolean): ClaimCheck[] {
  const runs = evidenceOf(events);
  const lastEdit = lastEditSeq(events);
  return claims.map((claim) => {
    if (claim.kind === "fixed") return checkFixed(claim, runs, lastEdit);
    if (claim.kind === "commit") return checkCommit(claim, events, commitExists);
    return checkRun(claim, claim.kind, runs, lastEdit);
  });
}
