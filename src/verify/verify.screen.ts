import type { TraceEvent } from "../supervise/worker.trace.ts";
import { needsVerify } from "./verify.risk.ts";
import type { Clearing, ReportRecord, ReportStatus } from "./verify.types.ts";

// The screen check (docs/plans/standard-parts.md part B): work with a screen is not checked until someone opened a
// picture of it. It is a need of its own, next to the other reasons to verify; a record is resolved when both are cleared.

const UI_FILE = /\.(?:tsx|jsx|vue|svelte|css|scss|less|html)$/i;
/** Tests, stories and docs draw no screen of the product. */
const NO_SCREEN = /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures|stories|docs?)\/|\.(?:test|spec|stories)\.[^/]+$/i;
const SCRATCH = /^(?:\/private)?(?:\/tmp|\/var\/folders)\//;
const PICTURE = /\.(?:png|jpe?g|webp)$/i;
/** A review that sends the work back; "no FAIL", "0 FAIL" and the "PASS/FAIL/NOT RUN" legend do not. */
const SENT_BACK = /\bCHANGES REQUIRED\b|(?<!\b(?:no|No|0|zero) )(?<!PASS\/)\bFAIL\b/;

/** True when some edited file draws the screen. Paths inside `cwd` are judged relative to it. */
export function changesScreen(files: string[], cwd: string, status: ReportStatus | null): boolean {
  if (status === "FAILED" || status === "BLOCKED") return false;
  return files.some((f) => {
    const p = f.replace(/\\/g, "/");
    const rel = cwd && p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p;
    return UI_FILE.test(rel) && !NO_SCREEN.test(rel) && !SCRATCH.test(rel);
  });
}

/** The tool call that opened a picture successfully (a Read of a png, jpg or webp), or null. */
export function lookOf(events: TraceEvent[]): string | null {
  const ok = new Set(events.flatMap((e) => (e.kind === "result" && !e.isError ? [e.id] : [])));
  const look = events.find((e) => e.kind === "call" && e.name === "Read" && !!e.path && PICTURE.test(e.path) && ok.has(e.id));
  return look?.kind === "call" ? look.id : null;
}

/** A reviewer's or tester's report that does not send the work back. */
export const approves = (status: ReportStatus | null, report: string): boolean => status !== "FAILED" && status !== "BLOCKED" && !SENT_BACK.test(report);

/** The screen still has to be looked at. */
export const screenOpen = (r: ReportRecord): boolean => !!r.screen && !r.cleared?.screen;

/** Another reason to verify is still open. A record without a screen has only that. */
export const otherOpen = (r: ReportRecord): boolean => !r.screen || (!r.cleared?.other && needsVerify(r));

/** The record with one need cleared: resolved once nothing is open, else the clearing is kept on it. */
export function clearNeed(r: ReportRecord, need: "screen" | "other", by: Clearing): ReportRecord {
  if (!r.screen) return { ...r, resolved: by };
  const next: ReportRecord = { ...r, cleared: { ...r.cleared, [need]: by } };
  return screenOpen(next) || otherOpen(next) ? next : { ...next, resolved: next.cleared!.other ?? by };
}
