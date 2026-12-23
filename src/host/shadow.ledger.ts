import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ChangeEntry } from "./shadow.types.ts";

/** A history entry plus the two snapshot trees Undo needs and when the first was taken (never sent to clients; `began` is missing on older rows). */
export interface LedgerRow extends ChangeEntry { before: string | null; after: string | null; began?: string }

export const entryOf = ({ before: _b, after: _a, began: _s, ...entry }: LedgerRow): ChangeEntry => entry;

/** Append-only `changes.jsonl`: a later line with the same id replaces the earlier one. Cheap enough to re-read; ponytail: index it if histories pass ~10k rows. */
export class Ledger {
  constructor(private readonly file: string, private readonly log: (m: string) => void) {}

  append(row: LedgerRow): void {
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, `${JSON.stringify(row)}\n`);
  }

  /** Folded rows, newest first. */
  all(): LedgerRow[] {
    if (!existsSync(this.file)) return [];
    const by = new Map<string, LedgerRow>();
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line) as LedgerRow;
        by.set(row.id, row);
      } catch (err) {
        this.log(`changes ledger ${this.file}: skipped an unreadable line: ${(err as Error).message}`);
      }
    }
    return [...by.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  get(id: string): LedgerRow | undefined {
    return this.all().find((r) => r.id === id);
  }
}

/** One page: rows older than `before`, empty finished rows left out; `next` is the `at` to continue from. */
export function pageOf(rows: LedgerRow[], limit: number, before?: string): { entries: ChangeEntry[]; next: string | null } {
  const shown = rows.filter((r) => (before === undefined || r.at < before) && !(r.state === "done" && !r.files.length));
  const entries = shown.slice(0, limit).map(entryOf);
  return { entries, next: shown.length > limit ? entries[entries.length - 1]!.at : null };
}
