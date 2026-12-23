import type { WorkerView } from "../../host/workers.types.ts";
import type { CheckedReport } from "../../server/checked.api.ts";
import type { TraceEvent } from "../../supervise/worker.trace.ts";
import { checkClaims, type CheckClass } from "../../verify/verify.match.ts";
import { parseTestOutput } from "../../verify/verify.testout.ts";
import { plural } from "./format.ts";
import type { ToolCall } from "./managers.model.ts";
import { useDockRead } from "./workspace.dock.read.ts";
import { apiJson } from "./workspace.files.ts";

// What backs an answer that says the work is done (P11). The answer's words only decide whether to look; what is shown comes from its own
// commands, by the rules that check a helper's report (src/verify), and from those checks. A helper's word alone is never evidence.

export interface EvidencePart { text: string; href?: string }

const DONE = /(?<!\b(?:not|never|isn['’]t|aren['’]t|n['’]t|tidak|belum|bukan)\s(?:yet\s|fully\s|quite\s)?)\b(?:done|finished|completed?|fixed|works now|all set|selesai|beres|sudah (?:jadi|diperbaiki|berfungsi|jalan)|berhasil)\b/i;
export const saysDone = (text: string): boolean => DONE.test(text);

const CHECKS: Record<CheckClass, string> = { tests: "tests passed", typecheck: "type check passed", build: "build passed", lint: "style check passed" };
const CLASSES = Object.keys(CHECKS) as CheckClass[];
const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)$/m;

const field = (c: ToolCall, name: string): string | undefined => {
  const v = (c.input as Record<string, unknown> | null)?.[name];
  return typeof v === "string" ? v : undefined;
};
const command = (c: ToolCall): string | undefined => (c.name === "Bash" ? field(c, "command") : undefined);

/** The calls as src/verify reads them; one sent to the background, stopped or still running has no known end. */
function traceOf(calls: readonly ToolCall[]): TraceEvent[] {
  return calls.flatMap((c, seq): TraceEvent[] => {
    const cmd = command(c);
    const path = field(c, "file_path") ?? field(c, "notebook_path");
    const text = c.preview ?? "";
    const known = c.status !== "running" && !(c.input as { run_in_background?: unknown } | null)?.run_in_background;
    const code = /^Exit code (\d+)/.exec(text)?.[1];
    const tests = cmd ? parseTestOutput(text) : null;
    return [
      { kind: "call", seq, id: c.id, name: c.name, edit: EDITS.has(c.name), ts: null, ...(cmd ? { cmd } : {}), ...(path ? { path } : {}) },
      ...(known ? [{ kind: "result" as const, id: c.id, isError: c.status === "error", exit: code ? Number(code) : c.status === "error" ? null : 0, text, ts: null, ...(tests ? { tests } : {}) }] : []),
    ];
  });
}

/** The checked reports of a chat's helpers, read again when `key` changes. One that cannot be read says nothing. */
export function useCheckedReports(chat: string, on: boolean, key: string): readonly CheckedReport[] | undefined {
  const read = useDockRead(() => apiJson<{ reports: CheckedReport[] }>("GET", `/api/managers/${encodeURIComponent(chat)}/checked`).then((r) => r.reports), { on, ms: 0, key: `${chat}:${key}` });
  return on && !read.fail && read.data ? read.data : undefined;
}

/** What backs the answer, or nothing: it claims nothing, nothing was recorded, or a check of it failed. `helpers`: those that worked on it. */
export function evidenceOf(text: string, calls: readonly ToolCall[], helpers: readonly Pick<WorkerView, "agentId" | "endedAt">[] = [], checked: readonly CheckedReport[] = []): EvidencePart[] {
  if (!saysDone(text)) return [];
  // A run from before a helper stopped says nothing about what that helper still changed.
  const from = Math.max(0, ...helpers.map((h) => (h.endedAt ? Date.parse(h.endedAt) : Infinity)));
  const own = from ? calls.filter((c) => EDITS.has(c.name) || (c.startedAt ?? 0) >= from) : calls;
  const checks = checkClaims(CLASSES.map((kind) => ({ kind, text: kind })), traceOf(own), () => false);
  if (checks.some((c) => c.verdict === "contradicted")) return [];
  const lastEdit = own.findLastIndex((c) => EDITS.has(c.name));
  const pictures = own.slice(lastEdit + 1).reduce((n, c) => n + (c.name === "Read" ? 0 : c.images?.filter((i) => !i.missing && !i.deleted).length ?? 0), 0);
  const pull = calls.findLast((c) => c.status === "done" && /\bgh pr create\b/.test(command(c) ?? ""))?.preview?.match(PULL);
  const reports = checked.filter((r) => helpers.some((h) => h.agentId === r.agentId));
  const tests = reports.reduce((n, r) => n + (r.tests ?? 0), 0);
  return [
    ...checks.filter((c) => c.verdict === "verified").map((c) => {
      const n = c.claim.kind === "tests" ? c.evidence?.tests?.pass : undefined;
      return { text: n ? `${plural(n, "test")} passed` : CHECKS[c.claim.kind as CheckClass] };
    }),
    ...(pictures ? [{ text: plural(pictures, "picture") }] : []),
    ...(pull ? [{ text: `pull request ${pull[1]}`, href: pull[0] }] : []),
    ...(reports.length ? [{ text: `${reports.length < helpers.length ? `${reports.length} of ` : ""}${plural(helpers.length, "helper report")} checked${tests ? ` (${plural(tests, "test")} passed)` : ""}` }] : []),
  ];
}
