import { Sparkles } from "lucide-react";
import type { ClaudeProject } from "../../server/claude.types.ts";
import { ClaudeTabs, LayerChips, ProjectPicker } from "@/components/claude.tabs.tsx";
import { ConnectionCard } from "@/components/claude.connection.tsx";
import { ClaudeLocationCard } from "@/components/claude.location.tsx";
import { CommandsTab } from "@/components/claude.commands.tsx";
import { HooksTab } from "@/components/claude.hooks.tsx";
import { McpTab } from "@/components/claude.mcp.tsx";
import { MemoryTab } from "@/components/claude.memory.tsx";
import { PluginsTab } from "@/components/claude.plugins.tsx";
import { SettingsTab } from "@/components/claude.settings.tsx";
import { SkillsTab } from "@/components/claude.skills.tsx";
import { StatusLineCard } from "@/components/claude.statusline.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { parseProject, parseQuery, parseTab, type ClaudeTab } from "@/lib/claude.params.ts";

const SUBTITLE = "What Claude Code loads here, and where it comes from. Secrets are never shown.";

/** The tab body for `tab`; keyed by project so a project change restarts the tab's state and fetch. `q` is the search text. */
export function ClaudeTabBody({ tab, project, readOnly, q = "" }: { tab: ClaudeTab; project: string | undefined; readOnly: boolean; q?: string }) {
  const p = { project, readOnly, q };
  switch (tab) {
    case "settings": return <SettingsTab key={project ?? ""} {...p} />;
    case "skills": return <SkillsTab key={project ?? ""} {...p} />;
    case "plugins": return <PluginsTab key={project ?? ""} {...p} />;
    case "commands": return <CommandsTab key={project ?? ""} {...p} />;
    case "mcp": return <McpTab key={project ?? ""} {...p} />;
    case "hooks": return <HooksTab key={project ?? ""} {...p} />;
    case "memory": return <MemoryTab key={project ?? ""} {...p} />;
  }
}

/** `#/claude?tab=&project=&q=`: Claude Code settings, CLAUDE.md, skills, commands, plugins, MCP and hooks. Only the open tab fetches. */
export function ClaudePage({ params }: { params: URLSearchParams }) {
  const tab = parseTab(params.get("tab"));
  const project = parseProject(params.get("project"));
  const q = parseQuery(params.get("q"));
  const readOnly = useWriteStatus().status !== "write";
  const projects = useApi<ClaudeProject[]>("/api/claude/projects");
  const known = project ? projects.data?.find((p) => p.cwd === project) ?? { name: project.split("/").filter(Boolean).at(-1) ?? project, path_display: project } : undefined;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Claude Code" icon={Sparkles} description={SUBTITLE} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
        <ProjectPicker projects={projects.data ?? []} value={project} tab={tab} q={q} />
        <LayerChips project={known} />
      </div>
      <ClaudeTabs tab={tab} project={project} q={q} />
      {tab === "settings" && !q && <ClaudeLocationCard readOnly={readOnly} />}
      {tab === "settings" && !q && <ConnectionCard readOnly={readOnly} />}
      {tab === "settings" && !q && <StatusLineCard project={project} readOnly={readOnly} />}
      <ClaudeTabBody tab={tab} project={project} readOnly={readOnly} q={q} />
    </div>
  );
}
