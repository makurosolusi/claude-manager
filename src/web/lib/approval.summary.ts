import type { Approval } from "../../host/approvals.ts";
import { words } from "../../lang/lang.ts";
import type { PolicyChange } from "../../policy/policy.types.ts";
import { callNameOf } from "./manager.callname.ts";
import { getManagerRows } from "./managers.list.store.ts";

/** Longest input summary shown on a card. */
export const SUMMARY_MAX = 300;
const KEYS = ["command", "file_path", "path", "notebook_path", "url", "pattern", "query", "description"] as const;

/** One short line for what a tool call touches (Bash command, file path, ...); plain text, never markup. */
export function summarizeInput(input: Record<string, unknown>): string {
  for (const k of KEYS) {
    const v = input[k];
    if (typeof v === "string" && v.trim()) return v.length > SUMMARY_MAX ? `${v.slice(0, SUMMARY_MAX)}…` : v;
  }
  return "";
}

export interface AskQuestion { question: string; header?: string; multiSelect: boolean; options: { label: string; description?: string }[] }

/** Questions of an `AskUserQuestion` approval; malformed entries are dropped. */
export function questionsOf(a: Pick<Approval, "input">): AskQuestion[] {
  const raw = a.input.questions;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((q): AskQuestion[] => {
    if (!q || typeof q.question !== "string") return [];
    const options = (Array.isArray(q.options) ? q.options : []).flatMap((o: unknown) => (o && typeof (o as { label?: unknown }).label === "string" ? [o as AskQuestion["options"][number]] : []));
    return [{ question: q.question, multiSelect: q.multiSelect === true, options, ...(typeof q.header === "string" ? { header: q.header } : {}) }];
  });
}

/** Stands for an `ExitPlanMode` approval without plan text: in plan mode the CLI sends `input:{}` (PLAN/13 F7). A code: the card draws the sentence. */
export const PLAN_IN_CHAT = "plan-in-chat";

/** Plan text of an `ExitPlanMode` approval, or `PLAN_IN_CHAT` when the input carries none. */
export const planOf = (a: Pick<Approval, "input">): string => (typeof a.input.plan === "string" && a.input.plan.trim() ? a.input.plan : PLAN_IN_CHAT);

/** Id of the last assistant message, where a plan without input text was written; null when there is none. */
export const planMessageId = (messages: readonly { id: string; role: string }[]): string | null =>
  messages.findLast((m) => m.role === "assistant")?.id ?? null;

const SAY = words(
  {
    anotherDevice: "another device", thisComputer: "this computer",
    /** `by` of an answer no person gave here: the prompt was answered in the terminal, the host closed it (the chat stopped or changed mode), or nobody answered. */
    byItself: { terminal: "Answered in the terminal", host: "Cancelled: the chat stopped before you answered", timeout: "Refused by itself: nobody answered in time", away: "Refused by itself: you were away" },
    alreadyBy: (who: string) => `Already answered by ${who}`,
    managerNamed: (name: string) => `Manager ${name}`, aManager: "a manager", decidedBy: (who: string) => `Decided by ${who}`,
  },
  {
    anotherDevice: "perangkat lain", thisComputer: "komputer ini",
    byItself: { terminal: "Dijawab di terminal", host: "Dibatalkan: chat berhenti sebelum Anda menjawab", timeout: "Ditolak otomatis: tidak ada yang menjawab tepat waktu", away: "Ditolak otomatis: Anda sedang tidak ada" },
    alreadyBy: (who) => `Sudah dijawab oleh ${who}`,
    managerNamed: (name) => `Manager ${name}`, aManager: "seorang manager", decidedBy: (who) => `Diputuskan ${who}`,
  },
);

/** How the host stores an answer a manager gave (approvals.manager.ts). */
const BY_MANAGER = "manager:";

/** A manager's name by `manager:<id>`: from `names`, else the dashboard's list of managers; never the id. */
function managerWho(by: string, names: Record<string, string>): string {
  if (names[by]) return SAY().managerNamed(names[by]);
  const row = getManagerRows()?.find((m) => m.id === by.slice(BY_MANAGER.length));
  return row ? SAY().managerNamed(row.name?.trim() || callNameOf(row)) : SAY().aManager;
}

/** Who answered, as a person would say it: a device name, "this computer" for the dashboard itself, a manager's name, or the raw device id. */
export function whoAnswered(by: string | undefined, names: Record<string, string>): string {
  if (!by) return SAY().anotherDevice;
  if (by === "loopback") return SAY().thisComputer;
  if (by.startsWith(BY_MANAGER)) return managerWho(by, names);
  return names[by] ?? by;
}

/** "Decided by Manager parrot" for an answer that was not the owner's; null when a person or nobody answered. */
export const decidedByManager = (by: string | undefined, names: Record<string, string>): string | null =>
  by?.startsWith(BY_MANAGER) ? SAY().decidedBy(managerWho(by, names)) : null;

/** How an approval ended without an answer from the owner, in plain words; null when a person answered. */
export const endedByItself = (by: string | undefined): string | null => (by && (SAY().byItself as Record<string, string>)[by]) || null;

/** Collapsed text for a 409 `already answered by <id>`. */
export function alreadyAnswered(serverMessage: string, names: Record<string, string>): string {
  const by = /answered by (.+)$/.exec(serverMessage)?.[1];
  return endedByItself(by) ?? decidedByManager(by, names) ?? SAY().alreadyBy(whoAnswered(by, names));
}

export type Risk = "low" | "medium" | "high";
// Mirrors riskOf in policy/policy.request.ts (server-only module): high = allow on shell, web, mcp or push; medium = other allow.
const HIGH_CAPS = ["shell", "web", "mcp", "push"];
export const riskOf = (c: Pick<PolicyChange, "capability" | "decision">): Risk => (c.decision !== "allow" ? "low" : HIGH_CAPS.includes(c.capability) ? "high" : "medium");
/** The worst risk among the changes. */
export const worstRisk = (cs: readonly Pick<PolicyChange, "capability" | "decision">[]): Risk => (cs.some((c) => riskOf(c) === "high") ? "high" : cs.some((c) => riskOf(c) === "medium") ? "medium" : "low");
