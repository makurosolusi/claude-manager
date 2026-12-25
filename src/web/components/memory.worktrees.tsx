import { GitBranch } from "lucide-react";
import type { BrainListRow } from "../../brain/brain.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtInt, plural } from "@/lib/format.ts";
import type { MemoryDetail } from "@/lib/memory.actions.ts";
import { memoryHref, notesOf, rowName, worktreeNotes } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

interface Props {
  row: BrainListRow;
  readOnly: boolean;
  d: Pick<MemoryDetail, "merge" | "dropWorktree">;
  /** Reads the project list again after a merge or delete. */
  onChanged: () => void;
}

const SAY = words(
  {
    title: (n: number) => `${plural(n, "note")} from helper worktrees`, about: "Helpers that ran in their own worktree wrote these. Merge moves them into this project with their author, time and pin (notes already here are left out); Delete drops them. Both offer Undo.",
    notes: (n: number) => plural(n, "note"), merge: "Merge into project", del: "Delete",
  },
  {
    title: (n) => `${fmtInt(n)} catatan dari worktree helper`, about: "Ditulis helper yang bekerja di worktree sendiri. Gabungkan memindahkannya ke proyek ini beserta penulis, waktu dan sematannya (yang sudah ada dilewati); Hapus membuangnya. Keduanya bisa diurungkan.",
    notes: (n) => `${fmtInt(n)} catatan`, merge: "Gabungkan ke proyek", del: "Hapus",
  },
);

/** "N notes from helper worktrees":brains Claude Code worker worktrees left behind, with Merge into project / Delete. */
export function MemoryWorktrees({ row, readOnly, d, onChanged }: Props) {
  const list = (row.worktrees ?? []).filter((w) => notesOf(w) > 0);
  if (!list.length) return null;
  const t = SAY();
  return (
    <section aria-labelledby="memory-worktrees" className="rounded-lg border bg-card px-3 py-3 sm:px-4">
      <h3 id="memory-worktrees" className="flex items-center gap-2 px-2 text-sm font-semibold">
        <GitBranch aria-hidden className="size-4 text-muted-foreground" />
        {t.title(worktreeNotes(row))}
      </h3>
      <p className="px-2 text-xs text-muted-foreground">{t.about}</p>
      <ul className="mt-2 flex flex-col divide-y">
        {list.map((w) => (
          <li key={w.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2">
            <a href={memoryHref(w.key)} className="min-w-0 flex-1 rounded-sm outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring">
              <span className="block truncate font-mono text-[13px]">{rowName(w)}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{t.notes(notesOf(w))} · <RelativeTime iso={w.updatedAt} /></span>
            </a>
            {!readOnly && (
              <span className="flex gap-2">
                <Button size="sm" variant="outline" onClick={() => d.merge(row.key, w.key, rowName(w), onChanged)}>{t.merge}</Button>
                <Button size="sm" variant="ghost" onClick={() => d.dropWorktree(w.key, rowName(w), onChanged)}>{t.del}</Button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
