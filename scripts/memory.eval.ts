// bun scripts/memory.eval.ts --set <file> --engine today [--project <dir>] [--home <claude-manager home>] [--json]
// Says how often a memory search finds the right answer. --project: whose notes and chats (default: this dir's notes, all chats).
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { appDir } from "../src/app.paths.ts";
import { runMemoryEval, type MemoryEvalResult } from "../src/eval/memory.eval.ts";
import { memoryEngine } from "../src/eval/memory.eval.a.ts";
import { todayEngine, todayTriesEngine, type EngineOptions } from "../src/eval/memory.eval.today.ts";
import { parseQuestions, type Engine } from "../src/eval/memory.eval.types.ts";

const ENGINES: Record<string, (o: EngineOptions) => Engine> = { today: todayEngine, "today-tries": todayTriesEngine, A: memoryEngine };
const USAGE = `usage: bun scripts/memory.eval.ts --set <file> --engine ${Object.keys(ENGINES).join("|")} [--project <dir>] [--home <dir>] [--json]`;

const share = (rate: number, of: number) => `${rate.toFixed(2)} (${Math.round(rate * of)}/${of})`;
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
const report = (r: MemoryEvalResult): string => [
  `engine ${r.engine}, ${r.questions} questions`,
  `hit@1 ${share(r.hitAt1, r.questions)}  hit@5 ${share(r.hitAt5, r.questions)}  MRR ${r.mrr.toFixed(2)}`,
  `time p50 ${r.ms.p50.toFixed(1)} ms, p95 ${r.ms.p95.toFixed(1)} ms`,
  `memory at rest ${mb(r.rss.rest)}, peak ${mb(r.rss.peak)}`,
  `missed: ${r.missed.join(" ") || "none"}`,
].join("\n");

async function main(): Promise<void> {
  const { values: v } = parseArgs({ options: { set: { type: "string" }, engine: { type: "string" }, project: { type: "string" }, home: { type: "string" }, json: { type: "boolean" } } });
  if (!v.set || !v.engine) throw new Error(USAGE);
  if (!Object.hasOwn(ENGINES, v.engine)) throw new Error(`unknown engine ${v.engine}\n${USAGE}`);
  const file = Bun.file(v.set);
  if (!(await file.exists())) throw new Error(`no question set at ${resolve(v.set)}`);
  const questions = parseQuestions(await file.text(), v.set);
  if (v.home) process.env.CLAUDE_MANAGER_HOME = resolve(v.home);
  appDir(); // refuses a home it may not touch before anything is read
  const project = v.project ? resolve(v.project) : undefined;
  const result = await runMemoryEval(ENGINES[v.engine]!({ cwd: project ?? process.cwd(), chatFolder: project }), questions);
  console.log(v.json ? JSON.stringify(result) : report(result));
}

main().catch((err: unknown) => {
  console.error(`memory.eval: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
