import type { MarketHirePreview } from "../../market/market.hire.ts";
import type { UpdateAction, UpdatePreview } from "../../market/market.update.ts";
import type { FileHirePreview } from "../../agentfile/agentfile.install.ts";
import { divisionsBody } from "@/components/division.choice.tsx";
import type { InstallChoice, PlanView } from "./agentfile.client.ts";

// What the install dialog asks for, per kind of plan. Pure, so each rule is tested without rendering.

export const UNVERIFIED_CODE = "Unverified. Contains code that runs on your machine. This file was not reviewed by any market.";
export const UNVERIFIED = "Unverified. This file was not reviewed by any market. Check what it asks for before installing.";
export const NOTHING = "Nothing to install.";

/** What the owner has ticked or chosen in the dialog. */
export interface Choices { codeOk: boolean; action: UpdateAction | null; accept: boolean; downgradeOk: boolean; picked: string[] }
export const NO_CHOICES: Choices = { codeOk: false, action: null, accept: false, downgradeOk: false, picked: [] };

export const isHire = (p: Pick<PlanView, "kind">) => p.kind === "market-hire" || p.kind === "file-hire";
export const isUpdate = (p: Pick<PlanView, "kind">) => p.kind === "market-update" || p.kind === "file-update" || p.kind === "downgrade";
/** same and conflict never install anything. */
export const isRefusal = (p: Pick<PlanView, "kind">) => p.kind === "same" || p.kind === "conflict";

export const hirePreview = (p: PlanView) => p.preview as MarketHirePreview | FileHirePreview;
export const updatePreview = (p: PlanView) => p.preview as UpdatePreview;

/** True when the file carries a skill folder with code (what the owner must consent to). */
export const carriesCode = (p: PlanView): boolean => !isRefusal(p) && !!(p.preview as { code?: unknown } | undefined)?.code;

/** An unsigned file's version is the time it was exported; show it as a date. A signed one keeps its "v1.2.0". */
export function versionText(p: Pick<PlanView, "signed">, v: string): string {
  if (p.signed) return `v${v}`;
  const t = Date.parse(v);
  return Number.isNaN(t) ? v : new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function titleOf(p: PlanView): string {
  if (isRefusal(p)) return p.kind === "same" ? `${p.name} is already installed` : `Can't install this file`;
  if (p.kind === "downgrade") return `Install an older ${p.name}?`;
  return isUpdate(p) ? `Update ${p.name}?` : `Install ${p.name}?`;
}

export const confirmLabelOf = (p: PlanView, c: Choices): string =>
  isUpdate(p) ? (p.kind === "downgrade" ? "Install older version" : "Apply update") : isHire(p) ? (c.picked.length ? "Install and add to team" : "Install") : "Install";

/** Why Confirm is off right now (shown under the body), or null when the owner may go ahead. */
export function blockReason(p: PlanView, c: Choices): string | null {
  if (isRefusal(p)) return NOTHING;
  if (carriesCode(p) && isHire(p) && !c.codeOk) return "Tick the box to confirm you reviewed the code.";
  if (!isUpdate(p)) return null;
  const u = updatePreview(p);
  if (p.kind === "downgrade" && !c.downgradeOk) return "Tick the box to install the older version.";
  if (u.edited && !c.action) return "Choose Keep mine or Take update.";
  if (u.toolsAdded.length > 0 && !c.accept) return "Tick the box to accept the new tools.";
  if (u.codeConsent && !c.codeOk) return "Tick the box to confirm you reviewed the code changes.";
  return null;
}

/** The consent fields of the install request: only what applies to this kind, only once given. */
export function installChoice(p: PlanView, c: Choices): InstallChoice {
  if (isHire(p)) return { ...divisionsBody(c.picked), ...(carriesCode(p) && c.codeOk ? { acceptCode: true as const } : {}) };
  const u = updatePreview(p);
  return {
    ...(c.action ? { action: c.action } : {}), ...(c.accept ? { acceptNewTools: true as const } : {}),
    ...(u.codeConsent && c.codeOk ? { acceptCodeChange: true as const } : {}), ...(p.kind === "downgrade" && c.downgradeOk ? { allowDowngrade: true as const } : {}),
  };
}

/** The success line after an install. */
export function doneText(p: PlanView, r: { name: string; backed_up: boolean; skill_backup?: string }, picked: readonly string[]): string {
  if (isUpdate(p)) {
    const what = p.kind === "downgrade" ? "replaced with the older version" : "updated";
    return `${r.name} was ${what}.${r.backed_up ? " Your edited copy was backed up first." : ""}${r.skill_backup ? ` Your edited skill folder was backed up to ${r.skill_backup}.` : ""}`;
  }
  return `Installed ${r.name}. ${picked.length ? "It is on your team now." : "It is under Available until you add it to a team."}`;
}
