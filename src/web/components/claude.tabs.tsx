import type { ClaudeProject } from "../../server/claude.types.ts";
import { cn } from "@/lib/cn.ts";
import { CLAUDE_TABS, claudeHref, type ClaudeTab } from "@/lib/claude.params.ts";

/** Tab links for the Claude page; the project stays in the URL while the tab changes. */
export function ClaudeTabs({ tab, project }: { tab: ClaudeTab; project: string | undefined }) {
  return (
    <nav aria-label="Claude sections" className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
      {CLAUDE_TABS.map((t) => (
        <a
          key={t.id} href={claudeHref(t.id, project)} aria-current={t.id === tab ? "page" : undefined}
          className={cn(
            "flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9",
            t.id === tab ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >{t.label}</a>
      ))}
    </nav>
  );
}

/** "All projects (user)" first, then manager projects (labelled), then recent ones. A saved project that is no longer known is kept as an option so the select never lies. */
export function ProjectPicker({ projects, value, tab }: { projects: ClaudeProject[]; value: string | undefined; tab: ClaudeTab }) {
  const ordered = [...projects.filter((p) => p.manager), ...projects.filter((p) => !p.manager)];
  return (
    <label className="flex min-w-0 items-center gap-2 text-sm">
      <span className="shrink-0 text-muted-foreground">Project</span>
      <select
        value={value ?? ""} aria-label="Project"
        onChange={(e) => { location.hash = claudeHref(tab, e.target.value || undefined); }}
        className="h-11 min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 text-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:h-9 sm:max-w-96"
      >
        <option value="">All projects (user)</option>
        {value && !projects.some((p) => p.cwd === value) && <option value={value}>{value}</option>}
        {ordered.map((p) => <option key={p.cwd} value={p.cwd}>{p.manager ? `${p.name} (manager)` : p.name} · {p.path_display}</option>)}
      </select>
    </label>
  );
}
