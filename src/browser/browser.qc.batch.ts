import type { BrowserDeps } from "./browser.deps.ts";
import { PAGE_TEXT_MAX } from "./browser.qc.text.ts";

// Several agent-browser commands in one process: each step of a plan says what to do with its own answer.

interface Step { success?: boolean; error?: string | null; result?: Record<string, unknown> | null }
type Take = (result: Record<string, unknown>) => void;
export interface Plan { command: string[]; take?: Take; failed?: (why: string) => void }

/** Not cut short here: that is done once the secrets are masked (browser.qc.text.ts). */
const firstLine = (text: string) => text.trim().split("\n")[0]!.slice(0, PAGE_TEXT_MAX);
/** The page's answer of an `eval` step. */
export const said = <T>(result: Record<string, unknown>) => JSON.parse(String(result.result)) as T;

/** Runs the steps in one process and hands each answer to its step; an error text when agent-browser gave none. */
export async function runPlan(run: BrowserDeps["run"], id: string, plan: Plan[], pageTimeoutMs?: number): Promise<string | null> {
  const r = await run(["--session", id, "--json", "batch"], JSON.stringify(plan.map((p) => p.command)), pageTimeoutMs ? { pageTimeoutMs } : undefined);
  let steps: Step[];
  try {
    steps = JSON.parse(r.out) as Step[];
  } catch {
    return firstLine(r.err || r.out) || `agent-browser ended with code ${r.code}`;
  }
  if (!Array.isArray(steps)) return firstLine((steps as Step).error ?? r.err) || "agent-browser gave no answer";
  plan.forEach((p, i) => {
    const s = steps[i];
    if (!s?.success || !s.result) return p.failed?.(firstLine(s?.error ?? "no answer"));
    try {
      p.take?.(s.result);
    } catch (e) {
      p.failed?.(`unreadable answer (${firstLine((e as Error).message)})`);
    }
  });
  return null;
}
