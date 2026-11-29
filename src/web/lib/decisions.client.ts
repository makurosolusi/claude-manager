import type { LucideIcon } from "lucide-react";
import { ArrowUpRight, Check, Hand, X } from "lucide-react";
import type { Decision, DecisionRecord, Risk } from "../../policy/decisions.log.ts";
import type { DecisionProjectsResponse, DecisionsResponse } from "../../server/decisions.api.ts";
import type { ToneKey } from "./color.tokens.ts";
import { getJson } from "./api.client.ts";

export const DECISIONS_PATH = "/api/decisions";
export const DECISION_PROJECTS_PATH = "/api/decisions/projects";
export type { DecisionProjectsResponse, DecisionRecord, DecisionsResponse };

/** Badge per decision: tone, icon and the text that carries the meaning without colour. */
export const DECISION_BADGE: Record<Decision, { tone: ToneKey; icon: LucideIcon; label: string }> = {
  granted: { tone: "success", icon: Check, label: "Granted" },
  declined: { tone: "danger", icon: X, label: "Declined" },
  "did-it-myself": { tone: "neutral", icon: Hand, label: "Did it myself" },
  "escalated-to-owner": { tone: "warning", icon: ArrowUpRight, label: "Asked you" },
};
export const RISK_TONE: Record<Risk, ToneKey> = { low: "neutral", medium: "warning", high: "danger" };

export interface DecisionFilters { project?: string; decision?: Decision }

/** One page of the log; `before` is the previous page's `next`. */
export const fetchDecisions = (f: DecisionFilters, before?: number) =>
  getJson<DecisionsResponse>(DECISIONS_PATH, { project: f.project || undefined, decision: f.decision, before });

/** "Manager 1a2b3c4d", or "Main session" for a decision recorded from the interactive session. */
export const managerLabel = (r: Pick<DecisionRecord, "managerId" | "sessionId">) =>
  r.managerId ? `Manager ${r.managerId.slice(0, 8)}` : "Main session";

/** The risk-check flags in words: "can't undo, outside project, secrets"; empty when none applies. */
export const riskFlags = (r: DecisionRecord["riskCheck"]) =>
  [!r.reversible && "can't undo", r.outsideProject && "outside project", r.touchesSecrets && "secrets"].filter(Boolean).join(", ");
