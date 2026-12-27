import type { ClaudeProject } from "../../server/claude.types.ts";
import { ProjectName } from "@/components/name.mark.tsx";
import { Select } from "@/components/ui/select.tsx";
import { pillClass, PillNav } from "@/components/ui/tabs.tsx";
import { CLAUDE_TABS, claudeHref, type ClaudeTab } from "@/lib/claude.params.ts";
import { PAGE_SAY } from "@/lib/claude.page.words.ts";

/** Tab links for the Claude page; the project stays in the URL while the tab changes and the search with it. */
export function ClaudeTabs({ tab, project, q }: { tab: ClaudeTab; project: string | undefined; q?: string }) {
  return (
    <PillNav label={PAGE_SAY().sections} current={tab}>
      {CLAUDE_TABS.map((t) => (
        <a key={t.id} href={claudeHref(t.id, project, q)} aria-current={t.id === tab ? "page" : undefined} className={pillClass(t.id === tab)}>{t.label}</a>
      ))}
    </PillNav>
  );
}

/** "User (all projects)" first, then manager projects (labelled), then recent ones. A saved project no longer known stays an option so the select never lies. */
export function ProjectPicker({ projects, value, tab, q }: { projects: ClaudeProject[]; value: string | undefined; tab: ClaudeTab; q?: string }) {
  const ordered = [...projects.filter((p) => p.manager), ...projects.filter((p) => !p.manager)];
  const t = PAGE_SAY();
  return (
    <label className="flex w-full min-w-0 items-center gap-2 text-sm sm:w-auto">
      <span className="shrink-0 text-muted-foreground">{t.scope}</span>
      <Select label={t.scope} value={value ?? ""} onChange={(e) => { location.hash = claudeHref(tab, e.target.value || undefined, q); }} className="flex-1 sm:w-64 sm:flex-none">
        <option value="">{t.userScope}</option>
        {value && !projects.some((p) => p.cwd === value) && <option value={value}>{value}</option>}
        {ordered.map((p) => <option key={p.cwd} value={p.cwd}>{p.manager ? t.manager(p.name) : p.name} · {p.path_display}</option>)}
      </Select>
    </label>
  );
}

/** One line of the settings layers in play, lowest to highest precedence, plus the project name when one is picked. */
export function LayerChips({ project }: { project: Pick<ClaudeProject, "name" | "path_display"> | undefined }) {
  const t = PAGE_SAY();
  const layers = project ? [t.managed, t.user, t.project, t.local] : [t.managed, t.user];
  return (
    <p aria-label={t.layersLabel} className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <span className="shrink-0">{layers.join(" · ")}</span>
      {project && <ProjectName name={project.name} title={project.path_display} className="font-medium text-foreground" />}
    </p>
  );
}
