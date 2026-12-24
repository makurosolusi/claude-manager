import type { Engine, EvalHit, Question } from "./memory.eval.types.ts";

// Runs one engine over a question set. The result holds numbers and question ids only, never question or found text.

export interface MemoryEvalResult {
  engine: string;
  questions: number;
  /** Share of the questions with an answer in the first 1 and the first 5 hits, 0..1. */
  hitAt1: number;
  hitAt5: number;
  /** Mean of 1 / place of the first answer; 0 for a question without one. */
  mrr: number;
  ms: { p50: number; p95: number };
  /** Bytes of this process: before the first question, and the most seen after one. */
  rss: { rest: number; peak: number };
  /** Ids without an answer in the first 5. */
  missed: string[];
}

const TOP = 5;

/** Nearest-rank percentile of ascending `sorted`. */
const percentile = (sorted: number[], p: number): number => sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]!;

/** The place (1 = first) of the first hit that is wanted; 0 when none is. */
const placeOf = (hits: EvalHit[], want: EvalHit[]): number => hits.findIndex((h) => want.some((w) => w.source === h.source && w.ref === h.ref)) + 1;

export async function runMemoryEval(engine: Engine, questions: Question[]): Promise<MemoryEvalResult> {
  if (!questions.length) throw new Error(`engine ${engine.name}: no questions to ask`);
  const rest = process.memoryUsage.rss();
  let peak = rest;
  const times: number[] = [];
  const places: { id: string; place: number }[] = [];
  for (const question of questions) {
    const started = performance.now();
    let hits: EvalHit[];
    try {
      hits = await engine.search(question);
    } catch (err) {
      throw new Error(`engine ${engine.name}, question ${question.id}: ${(err as Error).message}`, { cause: err });
    }
    times.push(performance.now() - started);
    peak = Math.max(peak, process.memoryUsage.rss());
    places.push({ id: question.id, place: placeOf(hits, question.want) });
  }
  times.sort((a, b) => a - b);
  const within = (n: number) => places.filter((p) => p.place > 0 && p.place <= n).length / places.length;
  return {
    engine: engine.name,
    questions: places.length,
    hitAt1: within(1),
    hitAt5: within(TOP),
    mrr: places.reduce((sum, p) => sum + (p.place ? 1 / p.place : 0), 0) / places.length,
    ms: { p50: percentile(times, 0.5), p95: percentile(times, 0.95) },
    rss: { rest, peak },
    missed: places.filter((p) => !p.place || p.place > TOP).map((p) => p.id),
  };
}
