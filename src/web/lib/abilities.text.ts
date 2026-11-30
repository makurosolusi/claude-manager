import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";
import type { AuthorityResponse } from "./authority.client.ts";
import { levelFor, levelNote, modelLabel, spentText } from "./budget.model.ts";
import { fmtUsd, plural } from "./format.ts";
import { agentLabel, CAP_PLAIN, CAP_VERB, handSet, PROTECT_TEXT, type HandCell } from "./protection.text.ts";

/** What a manager may do, as sentences. Everything comes from live state; a part that has not loaded reads "—". */
export interface AbilitySource {
  manager: Pick<ManagerRecord, "id" | "model">;
  policy?: Pick<PolicyResponse, "protect" | "rows"> & { config?: PolicyResponse["config"] };
  authority?: Pick<AuthorityResponse, "delegation">;
  budget?: Pick<BudgetView, "settings" | "state">;
  /** Null from an older host, which does not list workers. */
  workers?: readonly Pick<WorkerView, "status">[] | null;
}
export interface Ability { title: string; lines: string[] }

export const UNKNOWN = "—";
export const OFF_TEXT = "Claude Code's own mode decides.";

/** One cell the owner set, e.g. "coder may not push." */
export function cellText({ row, cap, decision }: HandCell): string {
  const who = agentLabel(row);
  switch (decision) {
    case "allow": return `${who} may ${CAP_VERB[cap]}.`;
    case "ask": return `${who} must ask before it may ${CAP_VERB[cap]}.`;
    case "deny": return `${who} may not ${CAP_VERB[cap]}.`;
    case "default": return `${who}, ${CAP_VERB[cap]}: ${OFF_TEXT}`;
  }
}

function protection(p: AbilitySource["policy"]): string[] {
  if (!p) return [UNKNOWN];
  // Cells kept from a policy that is not installed are not enforced.
  const cells = p.config && !p.config.enabled ? [] : handSet(p.rows);
  return [p.protect === "off" ? OFF_TEXT : `${PROTECT_TEXT[p.protect][0]}. ${PROTECT_TEXT[p.protect][1]}`, ...cells.map(cellText)];
}

function delegation({ policy, authority }: AbilitySource): string[] {
  if (!policy || !authority) return [UNKNOWN];
  if (policy.protect !== "manager") return ["It is not asked to grant permissions in this protection mode."];
  const { caps, maxTtlMin } = authority.delegation;
  return caps.length ? [`It may grant its workers: ${caps.map((c) => CAP_PLAIN[c]).join(", ")}. Each grant lasts up to ${maxTtlMin} min.`] : ["It may not grant its workers anything."];
}

export function budgetAbility({ manager, budget: b }: Pick<AbilitySource, "manager" | "budget">): string[] {
  if (!b) return [UNKNOWN];
  if (!b.settings.enabled) return ["The budget is off."];
  const own = b.state.perManager[manager.id];
  const note = levelNote(levelFor(b.state, manager.id));
  return [
    `All managers spent est. ${spentText(b.state)} today.`,
    ...(own ? [`This manager spent est. ${fmtUsd(own.spentTodayUsd)}${own.limitTodayUsd === undefined ? "" : ` of its own ${fmtUsd(own.limitTodayUsd)}`} today.`] : []),
    ...(note ? [`${note}.`] : []),
  ];
}

function team(workers: AbilitySource["workers"]): string[] {
  if (!workers) return [UNKNOWN];
  if (workers.length === 0) return ["It has no workers yet."];
  const n = (...s: WorkerView["status"][]) => workers.filter((w) => s.includes(w.status)).length;
  return [`${plural(workers.length, "worker")}: ${n("running", "stopping")} running, ${n("paused")} paused, ${n("stopped", "completed", "failed")} ended.`];
}

/** Model, protection, delegation, budget and team. */
export const abilities = (s: AbilitySource): Ability[] => [
  { title: "Model", lines: [s.manager.model ? `It runs on ${modelLabel(s.manager.model)}, picked for this manager.` : "It runs on the model set for its role."] },
  { title: "Protection", lines: protection(s.policy) },
  { title: "What it may grant", lines: delegation(s) },
  { title: "Budget", lines: budgetAbility(s) },
  { title: "Team", lines: team(s.workers) },
];
