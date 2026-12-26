import type { LucideIcon } from "lucide-react";
import { ArrowUpRight, Check, Hand, X } from "lucide-react";
import type { Decision, DecisionRecord, Risk } from "../../policy/decisions.log.ts";
import type { DecisionProjectsResponse, DecisionsResponse } from "../../server/decisions.api.ts";
import { words } from "../../lang/lang.ts";
import type { ToneKey } from "./color.tokens.ts";
import { getJson } from "./api.client.ts";
import { managerName, startCap, type ManagerLabel } from "./plain.names.ts";

export const DECISIONS_PATH = "/api/decisions";
export const DECISION_PROJECTS_PATH = "/api/decisions/projects";
export type { DecisionProjectsResponse, DecisionRecord, DecisionsResponse };

const SAY = words(
  {
    granted: "Granted", declined: "Declined", "did-it-myself": "Did it myself", "escalated-to-owner": "Asked you",
    main: "Main session", cantUndo: "can't undo", outside: "outside project", secrets: "secrets",
  },
  {
    granted: "Diberikan", declined: "Ditolak", "did-it-myself": "Dikerjakan sendiri", "escalated-to-owner": "Ditanyakan ke Anda",
    main: "Sesi utama", cantUndo: "tidak bisa dibatalkan", outside: "di luar proyek", secrets: "rahasia",
  },
);

const badge = (decision: Decision, tone: ToneKey, icon: LucideIcon) => ({ tone, icon, get label() { return SAY()[decision]; } });
/** Badge per decision: tone, icon and the text that carries the meaning without colour. */
export const DECISION_BADGE: Record<Decision, { tone: ToneKey; icon: LucideIcon; label: string }> = {
  granted: badge("granted", "success", Check),
  declined: badge("declined", "danger", X),
  "did-it-myself": badge("did-it-myself", "neutral", Hand),
  "escalated-to-owner": badge("escalated-to-owner", "warning", ArrowUpRight),
};
export const RISK_TONE: Record<Risk, ToneKey> = { low: "neutral", medium: "warning", high: "danger" };

export interface DecisionFilters { project?: string; decision?: Decision }

/** One page of the log; `before` is the previous page's `next`. */
export const fetchDecisions = (f: DecisionFilters, before?: number) =>
  getJson<DecisionsResponse>(DECISIONS_PATH, { project: f.project || undefined, decision: f.decision, before });

/** The manager's name, or "Main session" for a decision recorded from the interactive session. */
export const managerLabel = (r: Pick<DecisionRecord, "managerId" | "sessionId">, manager: ManagerLabel = managerName) =>
  r.managerId ? startCap(manager(r.managerId)) : SAY().main;

/** The risk-check flags in words: "can't undo, outside project, secrets"; empty when none applies. */
export const riskFlags = (r: DecisionRecord["riskCheck"]) =>
  [!r.reversible && SAY().cantUndo, r.outsideProject && SAY().outside, r.touchesSecrets && SAY().secrets].filter(Boolean).join(", ");
