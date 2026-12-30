import { Search } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";

const SAY = words({ find: "Find a project" }, { find: "Cari proyek" });

export const FIND_ID = "workspace-find-project";

/** The "Find a project" box under the projects header; ⌘P focuses it and ↓ moves into the tree. */
export function ProjectsFind({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  const key = useKeyLabel("findProject");
  return (
    <div className="px-2 py-3">
      <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2 text-sm focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30 max-sm:h-11">
        <Search aria-hidden className="size-3.5 flex-none text-muted-foreground" />
        <input id={FIND_ID} type="search" aria-label={SAY().find} aria-keyshortcuts={ariaKeys("findProject")} placeholder={SAY().find} value={value} onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && value) { e.preventDefault(); onChange(""); } else if (e.key === "ArrowDown") { e.preventDefault(); document.querySelector<HTMLElement>("[data-projects-tree] [role=treeitem]")?.focus(); } }}
          className="min-w-0 flex-1 bg-transparent outline-hidden placeholder:text-muted-foreground" />
        {key && <kbd className="hidden flex-none font-sans text-[11px] text-muted-foreground sm:inline [@media(pointer:coarse)]:hidden">{key}</kbd>}
      </label>
    </div>
  );
}
