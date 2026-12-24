import { BRAIN_SECTIONS, type BrainItem, type BrainItemSrc, type BrainSectionId, type BrainView } from "./brain.types.ts";
import type { MemoryItem, MemorySource, UsageMap } from "./brain.memory.types.ts";

// A project brain as notes. Apart from brain.memory.ts (which writes notes and reaches the owner-words lookup and its
// sqlite) so the hooks, which only read, do not load that.

const BY: Record<BrainItemSrc, (i: BrainItem) => MemorySource["by"]> = {
  owner: () => "owner",
  model: () => "summarizer",
  update: (i) => `manager:${i.session ?? "unknown"}`,
};

/** A project brain item as a note, with its usage. */
export const toNote = (key: string, section: BrainSectionId, i: BrainItem & { replacedBy?: string }, usage: UsageMap): MemoryItem => ({
  ...(i.since ? { since: i.since } : {}), ...(i.until ? { until: i.until } : {}), ...(i.from ? { from: i.from } : {}), ...(i.replacedBy ? { replacedBy: i.replacedBy } : {}),
  id: i.id, text: i.text, scope: "project", pinned: !!i.pinned, createdAt: i.at, source: { project: key, by: BY[i.src](i) },
  uses: usage[i.id]?.uses ?? 0, ...(usage[i.id]?.lastUsedAt ? { lastUsedAt: usage[i.id]!.lastUsedAt } : {}), section,
  ...(i.ver ? { ver: true as const } : {}), ...(i.refs?.length ? { refs: i.refs } : {}),
});

export const projectNotes = (view: BrainView, usage: UsageMap): MemoryItem[] =>
  BRAIN_SECTIONS.flatMap((s) => view.sections[s].map((i) => toNote(view.key, s, i, usage)));
