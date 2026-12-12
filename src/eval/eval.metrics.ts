import { parseDeclared } from "../supervise/plan.declare.ts";
import type { TaskSummary, TrialMetrics, TrialRow } from "./eval.types.ts";

const SEPARATORS = /&&|\|\||[;|\n]/;
const REDIRECT = /\d*>>?\s*&?\S+/g;
const TEST_RUN = /^(?:bun\s+(?:run\s+)?test|npm\s+(?:run\s+)?test)\b(.*)$/;
const POLL = /^(?:sleep\s+\d|watch\s|tail\s+-\w*f)/;

const segments = (cmd: string) => cmd.split(SEPARATORS).map((s) => s.replace(REDIRECT, " ").trim());
/** A whole-suite run: `bun test` / `bun run test` / `npm test` whose arguments are only flags and their numeric values. */
const isFullSuite = (seg: string) => {
  const rest = TEST_RUN.exec(seg)?.[1];
  return rest !== undefined && rest.split(/\s+/).filter(Boolean).every((w) => w.startsWith("-") || /^\d+$/.test(w));
};

type Json = Record<string, any>;

/** What a trial's worker declared (PLAN/EXPECT, unclamped) next to what it did. */
export interface DeclaredVsActual { declaredMin?: number; declaredTokens?: number; actualMin: number; actualTokens: number }
const textOf = (e: Json): string => (Array.isArray(e.message?.content) ? e.message.content.filter((b: Json) => b?.type === "text").map((b: Json) => String(b.text ?? "")).join("\n") : "");

/** Declared vs actual minutes and tokens of a measured trial; undefined when the worker declared nothing. */
export function declaredVsActual(m: Pick<TrialMetrics, "workTokens" | "wallMs"> & { declared?: { expectedMin?: number; tokens?: number } }): DeclaredVsActual | undefined {
  if (!m.declared) return undefined;
  return { declaredMin: m.declared.expectedMin, declaredTokens: m.declared.tokens, actualMin: Math.round((m.wallMs / 60_000) * 10) / 10, actualTokens: m.workTokens };
}

/**
 * Metrics of one `claude -p --output-format stream-json` run. Work tokens count each message id once (the last chunk
 * wins, as chunks repeat the usage) and leave cache reads out, so a longer context does not look like more work.
 * `wallMs` is set by the caller.
 */
export function parseStream(raw: string): TrialMetrics & { declared?: { expectedMin?: number; tokens?: number } } {
  const byId = new Map<string, number>();
  const m: TrialMetrics & { declared?: { expectedMin?: number; tokens?: number } } = { workTokens: 0, costUsd: null, wallMs: 0, turns: 0, fullSuiteRuns: 0, polls: 0, resultText: "", isError: false, subtype: "" };
  const seenTools = new Set<string>();
  let firstText: string | null = null;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let e: Json;
    try {
      e = JSON.parse(line);
    } catch {
      continue; // a non-JSON line (a log or a cut-off write) carries no metric
    }
    if (e.type === "assistant" && e.message?.id) {
      const u = e.message.usage ?? {};
      if (firstText === null && textOf(e).trim()) {
        firstText = textOf(e);
        const d = parseDeclared(firstText);
        if (d) m.declared = { ...(d.expectedMin ? { expectedMin: d.expectedMin } : {}), ...(d.tokens ? { tokens: d.tokens } : {}) };
      }
      byId.set(e.message.id, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0));
      for (const b of Array.isArray(e.message.content) ? e.message.content : []) {
        if (b?.type !== "tool_use" || b.name !== "Bash" || seenTools.has(b.id)) continue;
        seenTools.add(b.id);
        const cmd = String(b.input?.command ?? "");
        const segs = segments(cmd);
        m.fullSuiteRuns += segs.filter(isFullSuite).length;
        m.polls += segs.filter((x) => POLL.test(x)).length;
      }
    } else if (e.type === "result") {
      m.costUsd = typeof e.total_cost_usd === "number" ? e.total_cost_usd : null;
      m.resultText = typeof e.result === "string" ? e.result : "";
      m.isError = !!e.is_error;
      m.subtype = e.subtype ?? "";
      m.turns = e.num_turns ?? 0;
    }
  }
  m.workTokens = [...byId.values()].reduce((a, b) => a + b, 0);
  return m;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Per-task summary of its trials: pass rate, pass^k (all passed) and medians. */
export function summarizeTask(rows: TrialRow[]): TaskSummary {
  const passes = rows.filter((r) => r.pass).length;
  // A timeout or harness error has zero tokens and cost: counting it would make a failure look cheap.
  const measured = rows.filter((r) => r.ran);
  const med = (f: (r: TrialRow) => number) => median(measured.map(f));
  return {
    task: rows[0]!.task, role: rows[0]!.role, trials: rows.length, passes, ran: measured.length, passRate: passes / rows.length, passAll: passes === rows.length,
    median: { workTokens: med((r) => r.workTokens), costUsd: med((r) => r.costUsd ?? 0), wallMs: med((r) => r.wallMs), turns: med((r) => r.turns), fullSuiteRuns: med((r) => r.fullSuiteRuns), polls: med((r) => r.polls) },
  };
}

/** One summary per task id, in task order. */
export function summarizeRows(rows: TrialRow[]): TaskSummary[] {
  const by = new Map<string, TrialRow[]>();
  for (const r of rows) by.set(r.task, [...(by.get(r.task) ?? []), r]);
  return [...by.values()].map(summarizeTask);
}
