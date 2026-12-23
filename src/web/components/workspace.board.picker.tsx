import { useEffect, useRef, useState } from "react";
import { Folder, Search } from "lucide-react";
import { pickerCandidates } from "@/lib/workspace.board.ts";
import type { ProjectNode } from "@/lib/workspace.sidebar.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { add: "Add a project", placeholder: "Search projects", search: "Search projects to add", noMatch: "No match", allIn: "Every project is in this tag" },
  { add: "Tambah proyek", placeholder: "Cari proyek", search: "Cari proyek untuk ditambahkan", noMatch: "Tidak ada yang cocok", allIn: "Semua proyek sudah punya tag ini" },
);

/** The small list a tag column's "+" opens: projects not yet in the tag, with a search; choosing one adds the tag. */
export function BoardPicker({ tag, projects, onPick, onClose }: { tag: string; projects: readonly ProjectNode[]; onPick: (project: string) => void; onClose: () => void }) {
  const t = SAY();
  const [q, setQ] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // Not autoFocus: that scrolls the board sideways to the input and clips the column at narrow widths.
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const list = pickerCandidates(projects, tag, q);
  return (
    <div role="group" aria-label={t.add} data-board-picker="" className="mx-2 mb-2 flex max-h-56 flex-none flex-col gap-1 rounded-lg border bg-popover p-1.5 shadow-sm">
      <label className="relative flex items-center">
        <Search aria-hidden className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground" />
        <input ref={input} type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t.placeholder} aria-label={t.search}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}
          className="h-7 w-full rounded-md border bg-background pl-7 pr-2 text-xs max-sm:h-11" />
      </label>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list.map((n) => (
          <li key={n.root.id}>
            <button type="button" onClick={() => onPick(n.root.id)} title={n.root.path_display}
              className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs hover:bg-surface-hover max-sm:min-h-11">
              <Folder aria-hidden className="size-3.5 flex-none text-muted-foreground" /><span className="min-w-0 truncate">{n.root.name}</span>
            </button>
          </li>
        ))}
        {list.length === 0 && <li className="px-2 py-1.5 text-xs text-muted-foreground">{q.trim() ? t.noMatch : t.allIn}</li>}
      </ul>
    </div>
  );
}
