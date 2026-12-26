import type { BudgetUse, MemoryItem } from "../../brain/brain.memory.types.ts";
import { fmtProject } from "@/lib/format.ts";
import { managerName, startCap, type ManagerLabel } from "@/lib/plain.names.ts";

export const GLOBAL_EMPTY_TEXT = "No global notes yet. Add a rule that should apply to every project.";
export const SUGGESTED_TITLE = "Suggested for all projects";
export const DIGEST_TITLE = "This week's digest";

/** "Global 620/1000 · Project 1400/1600", plus how many notes wait in the archive. */
export function budgetLine(b: BudgetUse): string {
  const archived = b.global.archived + b.project.archived;
  const base = `Global ${b.global.used}/${b.global.max} · Project ${b.project.used}/${b.project.max}`;
  return archived ? `${base} · ${archived} in the archive` : base;
}

const VIA_TEXT = { dashboard: "dashboard", telegram: "Telegram", cli: "terminal", migration: "", "owner-words": "" } as const;

/** True for a note written before approval existed and never confirmed ("unverified"); the API always stamps `approval`, so a missing one reads the same. */
export const isUnverified = (i: MemoryItem): boolean => (i.approval?.by ?? "legacy") === "legacy";

/**
 * "From your words · inbox#30" for a note found in the owner's own words, "Approved by you on 2026-11-29 via Telegram",
 * or "Unverified: not confirmed by you" for a legacy note.
 */
export function approverText(i: MemoryItem): string {
  const a = i.approval;
  if (!a || isUnverified(i)) return "Unverified: not confirmed by you";
  if (a.via === "owner-words") return `From your words · ${a.source ?? "your messages"}`;
  const via = VIA_TEXT[a.via];
  return `Approved by you on ${a.at.slice(0, 10)}${via ? ` via ${via}` : ""}`;
}

const quoted = (id: string, all: readonly MemoryItem[]) => {
  const n = all.find((x) => x.id === id);
  return n ? `${id} "${n.text}"` : id;
};

/** What approving the suggestion `c` would replace, in words; null when it replaces nothing. */
export const replacesText = (c: MemoryItem, notes: readonly MemoryItem[]): string | null => (c.replaces ? `Would replace ${quoted(c.replaces, notes)}` : null);

/** The notes and suggestions `c` may contradict, in words; null when none. A flag only: approving is never blocked. */
export const conflictsText = (c: MemoryItem, all: readonly MemoryItem[]): string | null => (c.conflicts?.length ? `May conflict with ${c.conflicts.map((id) => quoted(id, all)).join("; ")}` : null);

/** Who wrote a note, in plain words. */
export function sourceText(i: MemoryItem, manager: ManagerLabel = managerName): string {
  const from = i.source.project ? ` · from ${fmtProject(i.source.project.replace(/-/g, "/"))}` : "";
  if (i.source.by === "owner") return `You${from}`;
  if (i.source.by === "summarizer") return `Summarizer${from}`;
  return `${startCap(manager(i.source.by.slice("manager:".length)))}${from}`;
}
