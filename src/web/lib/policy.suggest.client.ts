import type { Suggestion } from "../../policy/policy.suggest.ts";
import { call } from "./managers.client.ts";
import { CAP_DOING, CAP_VERB } from "./policy.matrix.ts";

export const SUGGESTIONS_PATH = "/api/policy/suggestions";
const RISK_LABEL: Record<Suggestion["risk"], string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };

/** "Dismiss" (hidden for a week) or its Undo (`dismissed: false`). */
export const dismissSuggestion = (s: Pick<Suggestion, "row" | "cap">, dismissed = true): Promise<{ dismissed: boolean }> =>
  call("POST", `${SUGGESTIONS_PATH}/dismiss`, { row: s.row, cap: s.cap, dismissed });

/** The sentence parts: "reviewer was stopped from **pushing** 23 times this week" (the gerund is the bold part). */
export function suggestionWords(s: Pick<Suggestion, "row" | "cap" | "blocked" | "asked">): { before: string; doing: string; after: string } {
  const n = s.blocked + s.asked;
  return { before: `${s.row} was stopped from `, doing: CAP_DOING[s.cap], after: ` ${n} ${n === 1 ? "time" : "times"} this week` };
}

/** The whole sentence, plain. */
export const suggestionLine = (s: Pick<Suggestion, "row" | "cap" | "blocked" | "asked">): string => {
  const w = suggestionWords(s);
  return `${w.before}${w.doing}${w.after}`;
};

/** Primary button: "Allow reviewer to push", or "Let reviewer ask before pushing" for a Block → Ask step. */
export const suggestionAction = (s: Pick<Suggestion, "row" | "cap" | "to">): string =>
  s.to === "allow" ? `Allow ${s.row} to ${CAP_VERB[s.cap]}` : `Let ${s.row} ask before ${CAP_DOING[s.cap]}`;

/** Badge text for the risk of the step. */
export const riskLabel = (r: Suggestion["risk"]): string => RISK_LABEL[r];
