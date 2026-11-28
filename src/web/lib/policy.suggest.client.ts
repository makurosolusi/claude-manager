import type { Suggestion } from "../../policy/policy.suggest.ts";
import type { PolicyWriteResult } from "../../server/policy.types.ts";
import { call } from "./managers.client.ts";
import { setCell } from "./policy.write.ts";

export const SUGGESTIONS_PATH = "/api/policy/suggestions";

/** "Apply": writes the suggested cell through the Policy page's row PATCH (If-Match = the page's etag, so a stale page answers 412). */
export const applySuggestion = (s: Pick<Suggestion, "row" | "cap" | "to">, etag: string): Promise<PolicyWriteResult> =>
  setCell(s.row, { [s.cap]: s.to }, etag);

/** "File request": sends the suggestion to Needs you as an owner-filed policy request. */
export const fileSuggestion = (s: Pick<Suggestion, "row" | "cap" | "to">): Promise<{ status: string }> =>
  call("POST", `${SUGGESTIONS_PATH}/file`, { row: s.row, cap: s.cap, decision: s.to });

/** "coder.shell: ask → allow · blocked 12× this week · risk high" */
export function suggestionLine(s: Pick<Suggestion, "row" | "cap" | "from" | "to" | "blocked" | "asked" | "risk">): string {
  const counts = [s.blocked && `blocked ${s.blocked}×`, s.asked && `asked ${s.asked}×`].filter(Boolean).join(", ");
  return `${s.row}.${s.cap}: ${s.from} → ${s.to} · ${counts} this week · risk ${s.risk}`;
}
