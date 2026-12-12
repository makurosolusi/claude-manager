import type { TaskSummary, TrialMetrics, TrialRow } from "./eval.types.ts";

/** `bun test` with no file or name filter: only flags and redirects follow it. */
const FULL_SUITE = /\bbun\s+test(?:\s+(?:--?[\w-]+(?:=\S+)?|\d*>&?\S+))*\s*(?:$|[;&|)])/;
const POLL = /\bsleep\s+\d|\bwatch\s|\btail\s+-\w*f/;

type Json = Record<string, any>;

/**
 * Metrics of one `claude -p --output-format stream-json` run. Work tokens count each message id once (the last chunk
 * wins, as chunks repeat the usage) and leave cache reads out, so a longer context does not look like more work.
 * `wallMs` is set by the caller.
 */
export function parseStream(raw: string): TrialMetrics {
  const byId = new Map<string, number>();
  const m: TrialMetrics = { workTokens: 0, costUsd: null, wallMs: 0, turns: 0, fullSuiteRuns: 0, polls: 0, resultText: "", isError: false, subtype: "" };
  const seenTools = new Set<string>();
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
      byId.set(e.message.id, (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.output_tokens ?? 0));
      for (const b of Array.isArray(e.message.content) ? e.message.content : []) {
        if (b?.type !== "tool_use" || b.name !== "Bash" || seenTools.has(b.id)) continue;
        seenTools.add(b.id);
        const cmd = String(b.input?.command ?? "");
        if (FULL_SUITE.test(cmd)) m.fullSuiteRuns++;
        if (POLL.test(cmd)) m.polls++;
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
  const med = (f: (r: TrialRow) => number) => median(rows.map(f));
  return {
    task: rows[0]!.task, role: rows[0]!.role, trials: rows.length, passes, passRate: passes / rows.length, passAll: passes === rows.length,
    median: { workTokens: med((r) => r.workTokens), costUsd: med((r) => r.costUsd ?? 0), wallMs: med((r) => r.wallMs), turns: med((r) => r.turns), fullSuiteRuns: med((r) => r.fullSuiteRuns), polls: med((r) => r.polls) },
  };
}

/** One summary per task id, in task order. */
export function summarizeRows(rows: TrialRow[]): TaskSummary[] {
  const by = new Map<string, TrialRow[]>();
  for (const r of rows) by.set(r.task, [...(by.get(r.task) ?? []), r]);
  return [...by.values()].map(summarizeTask);
}
