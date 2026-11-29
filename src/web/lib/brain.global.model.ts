import type { BudgetUse, MemoryItem } from "../../brain/brain.memory.types.ts";
import { fmtProject } from "@/lib/format.ts";

export const GLOBAL_EMPTY_TEXT = "No global notes yet. Add a rule that should apply to every project.";
export const SUGGESTED_TITLE = "Suggested for all projects";

/** "Global 620/1000 · Project 1400/1600", plus how many notes wait in the archive. */
export function budgetLine(b: BudgetUse): string {
  const archived = b.global.archived + b.project.archived;
  const base = `Global ${b.global.used}/${b.global.max} · Project ${b.project.used}/${b.project.max}`;
  return archived ? `${base} · ${archived} in the archive` : base;
}

/** Who wrote a note, in plain words. */
export function sourceText(i: MemoryItem): string {
  const from = i.source.project ? ` · from ${fmtProject(i.source.project.replace(/-/g, "/"))}` : "";
  if (i.source.by === "owner") return `You${from}`;
  if (i.source.by === "summarizer") return `Summarizer${from}`;
  return `Manager ${i.source.by.slice("manager:".length, "manager:".length + 8)}${from}`;
}
