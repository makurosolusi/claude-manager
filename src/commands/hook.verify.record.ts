import { BOARD_CLOSE_TIMEOUT_MS } from "../board/board.types.ts";
import { HostCallError, HostDownError, hostCall } from "../host/host.client.ts";
import type { TraceEvent } from "../supervise/worker.trace.ts";
import type { Ask } from "../tasks/questions.detect.ts";
import { extractClaims, parseStatus } from "../verify/verify.claims.ts";
import { labelOf, masked, maskChecks } from "../verify/verify.label.ts";
import { checkClaims, filesOf } from "../verify/verify.match.ts";
import { classifyRisk, modelFamily, needsVerify, spotCheck } from "../verify/verify.risk.ts";
import { approves, changesScreen, clearNeed, lookOf, otherOpen, pending, screenOpen } from "../verify/verify.screen.ts";
import { listRecords, readRecord, writeRecord } from "../verify/verify.store.ts";
import { noteReport, noteReverts, spotRate, trackLevel, TRACK_BRIEF_CHARS } from "../verify/verify.track.ts";
import { type ReportRecord, RID_RE, ridOf } from "../verify/verify.types.ts";

// What the verify hooks do after a worker's report or a manager's stop (split from hook.verify.ts): the record and its
// reviews and track outcomes, and the closing card.

/** The record of a worker report from its transcript events and final text. Pure apart from `commitExists`. */
export function buildRecord(a: { key: string; agentId: string; role: string; cwd: string; report: string; events: TraceEvent[]; mgrOffset: number; overflow: string; reshaped: boolean; now: Date }, commitExists: (h: string) => boolean): ReportRecord {
  const rid = ridOf(a.agentId);
  const status = parseStatus(a.report);
  const checks = checkClaims(extractClaims(a.report), a.events, commitExists);
  const files = filesOf(a.events);
  const commands = a.events.flatMap((e) => (e.kind === "call" && e.cmd ? [e.cmd] : []));
  const model = a.events.flatMap((e) => (e.kind === "usage" && e.model && !e.model.startsWith("<") ? [e.model] : [])).at(-1) ?? "";
  const brief = a.events.find((e) => e.kind === "brief")?.text ?? "";
  const risk = classifyRisk(files, commands);
  const track = trackLevel(a.role, model);
  const spot = risk.level === "low" && spotCheck(rid, model, spotRate(track.level, model));
  const base = {
    v: 1 as const, rid, key: a.key, agentId: a.agentId, role: a.role, model, cwd: a.cwd, at: a.now.toISOString(), status,
    briefHash: Bun.hash(brief).toString(16), files, brief: masked(brief.slice(0, TRACK_BRIEF_CHARS)), track: { acc: track.acc, n: track.n }, commits: checks.flatMap((c) => (c.claim.kind === "commit" && c.verdict === "verified" && c.claim.ref ? [c.claim.ref] : [])),
    risk, checks: maskChecks(checks), shape: { chars: a.report.length, reshaped: a.reshaped, overflow: a.overflow }, spot, blocks: 0, mgrOffset: a.mgrOffset,
  };
  const screen = changesScreen(files, a.cwd, status);
  const r: ReportRecord = { ...base, ...(screen ? { screen } : {}), need: screen || needsVerify(base) ? "verify" : "none", label: "" };
  return { ...r, label: labelOf(r) };
}

/** Roles whose report counts as a review of another worker's report. */
export const REVIEW_ROLES: readonly string[] = ["reviewer", "tester", "debugger"];

/** A DONE, uncontradicted report by a review role whose brief cites open records clears them, when both models are known and of different families. */
export function resolveReviews(r: ReportRecord, brief: string): void {
  if (!REVIEW_ROLES.includes(r.role) || !r.model || r.status !== "DONE" || r.checks.some((c) => c.verdict === "contradicted")) return;
  for (const rid of new Set(brief.toLowerCase().match(RID_RE) ?? [])) {
    const cited = rid === r.rid ? null : readRecord(r.key, rid);
    if (!cited || !pending(cited) || !otherOpen(cited) || !cited.model || modelFamily(cited.model) === modelFamily(r.model)) continue;
    writeRecord(clearNeed(cited, "other", { how: "review", at: r.at, ref: r.rid }));
  }
}

/** Roles whose own look at a picture counts for the reports their brief cites. */
const LOOK_ROLES: readonly string[] = ["reviewer", "tester"];

/** A reviewer or tester that opened a picture and did not send the work back meets the screen need of the cited reports and of every earlier one. */
export function resolveLooks(r: ReportRecord, brief: string, report: string, events: TraceEvent[]): void {
  if (!LOOK_ROLES.includes(r.role) || !approves(r.status, report) || r.checks.some((c) => c.verdict === "contradicted") || !lookOf(events)) return;
  const rids = new Set(brief.toLowerCase().match(RID_RE) ?? []);
  const others = listRecords(r.key).filter((x) => x.rid !== r.rid); // oldest first
  const newest = others.filter((x) => rids.has(x.rid)).at(-1);
  if (!newest) return;
  for (const x of others) {
    if (x.at <= newest.at && pending(x) && screenOpen(x)) writeRecord(clearNeed(x, "screen", { how: "review", at: r.at, ref: r.rid }));
  }
}

/** The report's outcomes go to the track record, then the manager's reverted commits; a failure is one stderr line and never loses the label. */
export function trackOutcomes(r: ReportRecord, brief: string): void {
  try {
    noteReport(r, brief, REVIEW_ROLES);
    noteReverts(listRecords(r.key));
  } catch (err) {
    process.stderr.write(`claude-manager hook verify-subagent: track record for ${r.rid} failed: ${(err as Error).message.slice(0, 300)}\n`);
  }
}

/**
 * The closing card (Work board): the host builds and saves it from its own state. Fail-open within BOARD_CLOSE_TIMEOUT_MS: a stopped
 * host or an unknown manager (a terminal install the host does not own) is silent, any other failure is one stderr line.
 * During a host restart `hostCall` retries the refused connection through the gap, so the card is not dropped.
 */
const DID_NOT_ANSWER = /did not answer/;

/** `asks`: the questions the reply left for the owner; the host stores the new ones. */
export async function closeBoard(key: string, input: { background_tasks?: unknown }, asks: Ask[] = []): Promise<void> {
  try {
    await hostCall({ verb: "board.close", args: { managerId: key, backgroundTasks: input.background_tasks, ...(asks.length ? { asks } : {}) } }, { timeoutMs: BOARD_CLOSE_TIMEOUT_MS });
  } catch (err) {
    // A stopped host is normal; a host that did not answer in time is not, and says so (HostDownError, "did not answer").
    if ((err instanceof HostDownError && !DID_NOT_ANSWER.test(err.message)) || (err instanceof HostCallError && err.status === 404)) return;
    process.stderr.write(`claude-manager hook verify-stop: closing card for ${key} failed: ${(err as Error).message.slice(0, 300)}\n`);
  }
}
