import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { BudgetView } from "../../server/smart.budget.api.ts";
import type { AuthorityResponse } from "./authority.client.ts";
import { levelFor, levelNote, modelLabel } from "./budget.model.ts";
import { fmtUsd, plural } from "./format.ts";
import { agentLabel, CAP_PLAIN, capVerb, handSet, PROTECT_TEXT, type HandCell } from "./protection.text.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    off: "Claude Code's own mode decides.",
    may: (who: string, verb: string) => `${who} may ${verb}.`,
    mustAsk: (who: string, verb: string) => `${who} must ask before it may ${verb}.`,
    mayNot: (who: string, verb: string) => `${who} may not ${verb}.`,
    byDefault: (who: string, verb: string, off: string) => `${who}, ${verb}: ${off}`,
    notAsked: "It is not asked to grant permissions in this protection mode.",
    grants: (caps: string, min: number) => `It may grant its helpers: ${caps}. Each grant lasts up to ${min} min.`,
    noGrants: "It may not grant its helpers anything.",
    budgetOff: "The budget is off.",
    ofLimit: (spent: string, limit: string) => `${spent} of ${limit}`,
    allSpent: (spent: string) => `All managers spent est. ${spent} today.`,
    ownSpent: (spent: string, limit: string) => `This manager spent est. ${spent}${limit ? ` of its own ${limit}` : ""} today.`,
    paused: "Paused by budget.",
    noHelpers: "It has no helpers yet.",
    team: (total: number, running: number, paused: number, ended: number) => `${plural(total, "helper")}: ${running} running, ${paused} paused, ${ended} ended.`,
    runsOn: (model: string) => `It runs on ${model}, picked for this manager.`,
    runsOnRole: "It runs on the model set for its role.",
    model: "Model", protection: "Protection", mayGrant: "What it may grant", budget: "Budget", teamTitle: "Team",
  },
  {
    off: "Mode Claude Code sendiri yang memutuskan.",
    may: (who, verb) => `${who} boleh ${verb}.`,
    mustAsk: (who, verb) => `${who} harus bertanya dulu sebelum ${verb}.`,
    mayNot: (who, verb) => `${who} tidak boleh ${verb}.`,
    byDefault: (who, verb, off) => `${who}, ${verb}: ${off}`,
    notAsked: "Dalam mode perlindungan ini ia tidak diminta memberi izin.",
    grants: (caps, min) => `Ia boleh memberi pembantunya izin: ${caps}. Tiap izin berlaku paling lama ${min} menit.`,
    noGrants: "Ia tidak boleh memberi pembantunya izin apa pun.",
    budgetOff: "Anggaran dimatikan.",
    ofLimit: (spent, limit) => `${spent} dari ${limit}`,
    allSpent: (spent) => `Semua manager memakai perkiraan ${spent} hari ini.`,
    ownSpent: (spent, limit) => `Manager ini memakai perkiraan ${spent}${limit ? ` dari jatahnya ${limit}` : ""} hari ini.`,
    paused: "Dijeda karena anggaran.",
    noHelpers: "Ia belum punya pembantu.",
    team: (total, running, paused, ended) => `${total} pembantu: ${running} berjalan, ${paused} dijeda, ${ended} berakhir.`,
    runsOn: (model) => `Ia berjalan dengan ${model}, dipilih untuk manager ini.`,
    runsOnRole: "Ia berjalan dengan model yang diatur untuk perannya.",
    model: "Model", protection: "Perlindungan", mayGrant: "Yang boleh ia izinkan", budget: "Anggaran", teamTitle: "Tim",
  },
);

/** The English sentence for protection off; the page reads it in its own language. */
export const OFF_TEXT = SAY("en").off;

/** One cell the owner set, e.g. "coder may not push." */
export function cellText({ row, cap, decision }: HandCell): string {
  const t = SAY();
  const who = agentLabel(row);
  switch (decision) {
    case "allow": return t.may(who, capVerb(cap));
    case "ask": return t.mustAsk(who, capVerb(cap));
    case "deny": return t.mayNot(who, capVerb(cap));
    case "default": return t.byDefault(who, capVerb(cap), t.off);
  }
}

function protection(p: AbilitySource["policy"]): string[] {
  if (!p) return [UNKNOWN];
  // Cells kept from a policy that is not installed are not enforced.
  const cells = p.config && !p.config.enabled ? [] : handSet(p.rows);
  return [p.protect === "off" ? SAY().off : `${PROTECT_TEXT[p.protect][0]}. ${PROTECT_TEXT[p.protect][1]}`, ...cells.map(cellText)];
}

function delegation({ policy, authority }: AbilitySource): string[] {
  if (!policy || !authority) return [UNKNOWN];
  const t = SAY();
  if (policy.protect !== "manager") return [t.notAsked];
  const { caps, maxTtlMin } = authority.delegation;
  return [caps.length ? t.grants(caps.map((c) => CAP_PLAIN[c]).join(", "), maxTtlMin) : t.noGrants];
}

export function budgetAbility({ manager, budget: b }: Pick<AbilitySource, "manager" | "budget">): string[] {
  if (!b) return [UNKNOWN];
  const t = SAY();
  if (!b.settings.enabled) return [t.budgetOff];
  const own = b.state.perManager[manager.id];
  const { spentTodayUsd: spent, limitTodayUsd: limit } = b.state;
  return [
    t.allSpent(limit > 0 ? t.ofLimit(fmtUsd(spent), fmtUsd(limit)) : fmtUsd(spent)),
    ...(own ? [t.ownSpent(fmtUsd(own.spentTodayUsd), own.limitTodayUsd === undefined ? "" : fmtUsd(own.limitTodayUsd))] : []),
    // `levelNote` has one note, for a paused budget; its words are English only.
    ...(levelNote(levelFor(b.state, manager.id)) ? [t.paused] : []),
  ];
}

function team(workers: AbilitySource["workers"]): string[] {
  if (!workers) return [UNKNOWN];
  if (workers.length === 0) return [SAY().noHelpers];
  const n = (...s: WorkerView["status"][]) => workers.filter((w) => s.includes(w.status)).length;
  return [SAY().team(workers.length, n("running", "stopping"), n("paused"), n("stopped", "completed", "failed"))];
}

/** Model, protection, delegation, budget and team. */
export const abilities = (s: AbilitySource): Ability[] => {
  const t = SAY();
  return [
    { title: t.model, lines: [s.manager.model ? t.runsOn(modelLabel(s.manager.model)) : t.runsOnRole] },
    { title: t.protection, lines: protection(s.policy) },
    { title: t.mayGrant, lines: delegation(s) },
    { title: t.budget, lines: budgetAbility(s) },
    { title: t.teamTitle, lines: team(s.workers) },
  ];
};
