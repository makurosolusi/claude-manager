import {
  BRAIN_SECTIONS,
  BRAIN_TITLES,
  sectionCap,
  type BrainHistoryLine,
  type BrainItem,
  type BrainItemSrc,
  type BrainSectionId,
  type BrainSections,
  type BrainView,
} from "../../brain/brain.types.ts";
import type { BrainApi } from "@/lib/brain.client.ts";
import { fmtRelative, fmtUsd, plural } from "@/lib/format.ts";

/** Source badge text. */
export const SOURCE_LABEL: Record<BrainItemSrc, string> = { owner: "Owner", model: "Model", update: "Update" };
/** Most decisions the session rail's summary lists. */
export const SUMMARY_DECISIONS = 5;
/** Shown on a 412: someone else changed the brain after this page loaded it. */
export const STALE_TEXT = "Changed elsewhere";

export interface SectionRow {
  id: BrainSectionId;
  title: string;
  items: BrainItem[];
  cap: number;
}

/** The eight sections in file order (`BRAIN_SECTIONS`), items in file order: edits and the PUT keep that order, so nothing is re-sorted. */
export const sectionRows = (sections: BrainSections): SectionRow[] =>
  BRAIN_SECTIONS.map((id) => ({ id, title: BRAIN_TITLES[id], items: sections[id], cap: sectionCap(id) }));

export const isEmptyBrain = (sections: BrainSections): boolean => BRAIN_SECTIONS.every((s) => sections[s].length === 0);

/** "This week: $0.12 · last update 3m ago" (the update part reads "no updates yet" for a brain nobody wrote to). */
export function costLine(view: Pick<BrainView, "meta" | "updatedAt">, now: number): string {
  const last = view.updatedAt ?? view.meta.lastCheckpointAt ?? null;
  return `This week: ${fmtUsd(view.meta.costWeek.usd)} · ${last ? `last update ${fmtRelative(last, now)}` : "no updates yet"}`;
}

/** What the session rail shows: the goal, open tasks and the newest decisions (newest first). */
export function brainSummary(sections: BrainSections): { goal: BrainItem[]; tasks: BrainItem[]; decisions: BrainItem[] } {
  return { goal: sections.goal, tasks: sections.tasks, decisions: sections.decisions.slice(-SUMMARY_DECISIONS).reverse() };
}

export type BrainEdit =
  | { kind: "add"; section: BrainSectionId; text: string }
  | { kind: "update"; section: BrainSectionId; id: string; text: string }
  | { kind: "remove"; section: BrainSectionId; id: string };

/** `sections` with one edit applied, as owner. New items get `b<seq+1>` ids, the same scheme the store uses. Never mutates its input. */
export function applyEdit(view: Pick<BrainView, "seq" | "sections">, edit: BrainEdit, now: string): BrainSections {
  const list = view.sections[edit.section];
  const next: BrainItem[] =
    edit.kind === "add" ? [...list, { id: `b${view.seq + 1}`, text: edit.text, src: "owner", at: now }]
    : edit.kind === "remove" ? list.filter((i) => i.id !== edit.id)
    : list.map((i) => (i.id === edit.id ? { ...i, text: edit.text, src: "owner" as const, at: now } : i));
  return { ...view.sections, [edit.section]: next };
}

export type SaveResult = { ok: true; view: BrainView } | { ok: false; stale: boolean; error: string };

/** Saves one edit with the page's etag. A 412 answers `stale`, which the page words as "Changed elsewhere · Reload". */
export async function saveEdit(api: Pick<BrainApi, "put">, view: BrainView, edit: BrainEdit, now: string = new Date().toISOString()): Promise<SaveResult> {
  try {
    return { ok: true, view: await api.put(view.key, applyEdit(view, edit, now), view.etag) };
  } catch (e) {
    const status = (e as { status?: number }).status;
    return { ok: false, stale: status === 412, error: status === 412 ? STALE_TEXT : (e as Error).message };
  }
}

/** One history line as a sentence: who did it and how many changes. */
export function historyText(h: BrainHistoryLine): string {
  const who = { checkpoint: "Checkpoint", "brain-update": "Manager update", owner: "Owner edit", restore: "Undo" }[h.source];
  if (h.skipped) return `${who} skipped: ${h.skipped}`;
  return `${who} · ${plural(h.ops.length, "change")}`;
}

/** Undo is offered on a line that has an inverse and has not been undone by a later line (an undo can itself be undone). */
export const canUndo = (h: BrainHistoryLine, all: readonly BrainHistoryLine[]): boolean =>
  !!h.inverse?.length && !all.some((x) => x.undoes === h.ts);
