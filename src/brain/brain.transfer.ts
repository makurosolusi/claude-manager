import { CliError } from "../cli.error.ts";
import { listNotes, place, type Actor } from "./brain.memory.ts";
import type { MemoryItem, MemoryScope } from "./brain.memory.types.ts";
import { profileRefusal } from "./brain.profile.ts";
import { normalizeText } from "./brain.score.ts";
import { checkText } from "./brain.text.ts";
import { BRAIN_SECTIONS, type BrainSectionId } from "./brain.types.ts";

// Moving notes between machines: a full-fidelity export and an idempotent import. A note's "why" is stored folded into
// its text (": why <why>", the same fold as `brain add --why`); the export splits it back out so a peer keeps both.
// A task marked done is removed from the brain (brain.ops.ts), so a done state cannot be exported: only open tasks travel.

const WHY_MARK = ": why ";
export const EXPORT_FORMAT = "claude-manager-brain";

/** The note's text without its folded why, and the why (null when it has none). */
export function splitWhy(text: string): { text: string; why: string | null } {
  const at = text.lastIndexOf(WHY_MARK);
  return at > 0 ? { text: text.slice(0, at), why: text.slice(at + WHY_MARK.length) } : { text, why: null };
}

/** A note for `list --json`: the stored fields plus `section` (null for a global note) and `why`. */
export const withStructure = (n: MemoryItem) => ({ ...n, section: n.section ?? null, why: splitWhy(n.text).why });

export interface ExportedNote {
  scope: MemoryScope;
  section: string | null;
  text: string;
  why: string | null;
  pinned: boolean;
  createdAt: string;
  lastUsedAt?: string;
  uses: number;
  source: MemoryItem["source"];
}

export interface BrainExport { format: typeof EXPORT_FORMAT; version: 1; exportedAt: string; notes: ExportedNote[] }

/** Every live note of the layers selected, in file order. */
export function exportNotes(o: { scope?: MemoryScope; key?: string }, now = new Date()): BrainExport {
  const notes = listNotes(o).map((n): ExportedNote => {
    const { text, why } = splitWhy(n.text);
    return { scope: n.scope, section: n.section ?? null, text, why, pinned: n.pinned, createdAt: n.createdAt, ...(n.lastUsedAt ? { lastUsedAt: n.lastUsedAt } : {}), uses: n.uses, source: n.source };
  });
  return { format: EXPORT_FORMAT, version: 1, exportedAt: now.toISOString(), notes };
}

/** The notes of an export file's text (a bare `brain list --json` array is accepted too); throws naming the file and the problem. */
export function parseExport(raw: string, file: string): ExportedNote[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new CliError(`brain import: ${file} is not JSON (${(err as Error).message})`);
  }
  const list = Array.isArray(json) ? json : (json as { notes?: unknown } | null)?.notes;
  if (!Array.isArray(list)) throw new CliError(`brain import: ${file} has no notes list`);
  return list.map((n: Partial<ExportedNote> | null, i) => {
    if (!n || typeof n.text !== "string" || !n.text.trim()) throw new CliError(`brain import: ${file} note ${i + 1} has no text`);
    if (n.scope !== undefined && n.scope !== "global" && n.scope !== "project") throw new CliError(`brain import: ${file} note ${i + 1} has unknown scope "${String(n.scope)}"`);
    const section = n.section ?? null;
    if (section !== null && !(BRAIN_SECTIONS as readonly string[]).includes(section)) throw new CliError(`brain import: ${file} note ${i + 1} has unknown section "${section}"`);
    // A `brain list --json` item keeps its why folded in `text` too; split it so the why is not added twice.
    const split = n.why ? splitWhy(n.text) : null;
    const text = split && split.why === n.why ? split.text : n.text;
    return { ...n, text, scope: n.scope ?? "project", section, why: n.why ?? null, pinned: !!n.pinned } as ExportedNote;
  });
}

export interface ImportReport { added: number; skipped: number; total: number }

const fullText = (n: { text: string; why?: string | null }) => normalizeText(n.why?.trim() ? `${n.text}${WHY_MARK}${n.why.trim()}` : n.text);

/**
 * Adds the notes not already there (same layer, same section, same text). Sections, why, the owner's pins and created times are kept;
 * the importer becomes the writer of the owner's notes; a note the owner did not write stays a manager's (`manager:import`), unpinned,
 * so an import never turns a model's claim into the owner's word. All or nothing: every note is checked before the first write, and a
 * write that fails takes the earlier ones back. With `dryRun` nothing is written and the counts say what would happen.
 */
export async function importNotes(notes: ExportedNote[], o: { key?: string; actor: Actor; dryRun?: boolean }): Promise<ImportReport> {
  // Checked before any write, so a refusal never leaves half a file imported.
  const pins = notes.filter((n) => n.pinned).length;
  if (pins && o.actor !== "owner") throw new CliError(`brain import: ${pins} pinned note(s) in the file, and only the owner can pin; nothing was imported`);
  if (!o.key && notes.some((n) => n.scope === "project")) throw new CliError("project notes need a project (--project <dir>); nothing was imported");
  const byOwner = (n: ExportedNote) => n.source?.by === "owner";
  for (const [i, n] of notes.entries()) {
    const text = n.why ? `${n.text}${WHY_MARK}${n.why}` : n.text;
    const c = checkText(text, Infinity);
    const why = "reason" in c ? c.reason : n.scope === "global" && !byOwner(n) ? profileRefusal(text) : null;
    if (why) throw new CliError(`brain import: note ${i + 1}: ${why}; nothing was imported`);
  }
  const undos: (() => Promise<unknown>)[] = [];
  const have = new Set(listNotes({ key: o.key }).map((n) => `${n.scope}|${n.section ?? ""}|${normalizeText(n.text)}`));
  const report: ImportReport = { added: 0, skipped: 0, total: notes.length };
  for (const n of notes) {
    const section = n.scope === "global" ? "" : (n.section ?? "conventions");
    const sig = `${n.scope}|${section}|${fullText(n)}`;
    if (have.has(sig)) {
      report.skipped++;
      continue;
    }
    have.add(sig);
    if (o.dryRun) {
      report.added++;
      continue;
    }
    try {
      const r = await place({
        scope: n.scope, via: "migration", text: n.text, ...(n.why ? { why: n.why } : {}), pinned: n.pinned && byOwner(n), actor: byOwner(n) ? o.actor : "manager:import", key: o.key,
        ...(section ? { section: section as BrainSectionId } : {}), ...(Date.parse(n.createdAt) ? { now: new Date(n.createdAt) } : {}),
      });
      if (!r.merged) undos.unshift(r.undo);
      if (r.merged) report.skipped++;
      else report.added++;
    } catch (err) {
      let stuck = 0;
      for (const undo of undos) await undo().catch(() => void stuck++); // counted: the message says how many notes stayed
      const left = stuck ? `${stuck} of the notes added before it could not be taken back` : "nothing was imported";
      throw new Error(`brain import: a note could not be written, ${left}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
  }
  return report;
}
