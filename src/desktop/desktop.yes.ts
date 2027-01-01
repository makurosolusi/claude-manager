import { type DecisionInput, REASON_MAX, reasonProblem } from "../policy/decisions.log.ts";
import { leadTitle } from "./desktop.titles.ts";
import type { Agent, Ask } from "./desktop.types.ts";
import { askedLine } from "./desktop.words.ts";
import { DESKTOP_NAME } from "./desktop.name.ts";

// A manager chat answers Yes itself to a question that its own step raised, when that step only closes a window or quits a program (owner order
// 2026-12-31; docs/plans/ask-by-consequence-t2674.md, E6). As in host/approvals.manager.ts the hook refuses the command to every subagent, and what
// is left is checked here. Nothing here waits, so the question that was checked is the one that is answered.

export interface ManagerYes {
  /** The setting `managerApprovals`. Throws when config.json cannot be read. */
  allowed(): boolean;
  /** The project folder of a manager chat this host runs; undefined: it is none. Throws when the host's records cannot be read. */
  cwdOf(agentId: string): string | undefined;
  /** Without a policy no hook tells a worker from its manager. */
  hasPolicy(): boolean;
  /** Into the decision log; throws when it cannot be written. */
  record(decision: DecisionInput): void;
}

const NO_QUESTION = "No question is open: it was answered, it timed out, or none was asked. Give the step again to see whether it still asks.";
const NOT_THAT = "The question with this id is not open, and nothing was answered: another one is open now.";
const OTHERS = "This question is about another agent's step. Only that agent's manager chat or the owner answers it.";
const OWNERS = "Only the owner answers this one: a manager chat answers a question only when the step does nothing but close a window or quit a program.";
const OFF = "Only the owner answers: managers may not answer for him (Settings > Protection).";
const NO_MANAGER = "Only a manager chat that this host runs may answer. Ask the owner.";
const NO_POLICY = "No permission policy is installed, so a worker cannot be told apart from you. Ask the owner.";

/** What is wrong with the reason, or null. */
export const whyProblem = (why: unknown): string | null =>
  reasonProblem(why) ?? ((why as string).trim().length > REASON_MAX ? `reason is too long: at most ${REASON_MAX} characters` : null);

/** Checks and records a manager's Yes to the question `ask`. `no`: why it may not answer, and the open question stays. `yes`: the question to settle at once. */
export function managerYes(q: Ask | null, { agent, ask, why }: { agent: Agent; ask: string; why: string }, d: ManagerYes): { no: string } | { yes: string } {
  if (!q) return { no: NO_QUESTION };
  const own = q.agent.id === agent.id;
  // Another one took its place, maybe of a worker, which has the same agent id. Only one it may answer is told.
  if (q.id !== ask) return { no: own && q.closes ? `${NOT_THAT} ${askedLine(q)}` : NOT_THAT };
  if (!own) return { no: OTHERS };
  const title = q.closes && leadTitle(q.closes, "", q.app, "en");
  if (!title) return { no: OWNERS };
  try {
    if (!d.allowed()) return { no: OFF };
    const cwd = d.cwdOf(agent.id);
    if (cwd === undefined) return { no: NO_MANAGER };
    if (!d.hasPolicy()) return { no: NO_POLICY };
    // Before the answer: an answer nobody can see in the log never happens.
    d.record({
      project: cwd, managerId: agent.id, worker: "itself", summary: `${DESKTOP_NAME}: ${title}`, decision: "granted", reason: why,
      riskCheck: { reversible: false, outsideProject: false, touchesSecrets: false, risk: "medium", note: "a manager's Yes, not the owner's" },
    });
  } catch (err) {
    return { no: `Your answer could not be checked or written down, so nothing was answered: ${err instanceof Error ? err.message : String(err)}` };
  }
  return { yes: title };
}
