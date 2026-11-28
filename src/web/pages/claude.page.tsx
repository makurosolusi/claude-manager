import { Sparkles } from "lucide-react";
import type { ClaudeProject } from "../../server/claude.types.ts";
import { ClaudeTabs, ProjectPicker } from "@/components/claude.tabs.tsx";
import { CommandsTab } from "@/components/claude.commands.tsx";
import { HooksTab } from "@/components/claude.hooks.tsx";
import { McpTab } from "@/components/claude.mcp.tsx";
import { MemoryTab } from "@/components/claude.memory.tsx";
import { PluginsTab } from "@/components/claude.plugins.tsx";
import { SettingsTab } from "@/components/claude.settings.tsx";
import { SkillsTab } from "@/components/claude.skills.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useApi } from "@/lib/api.client.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { parseProject, parseTab, type ClaudeTab } from "@/lib/claude.params.ts";

const SUBTITLE = "What Claude Code loads here, and where it comes from. Secrets are never shown.";

/** The tab body for `tab`; keyed by project so a project change restarts the tab's state and fetch. */
export function ClaudeTabBody({ tab, project, readOnly }: { tab: ClaudeTab; project: string | undefined; readOnly: boolean }) {
  const p = { project, readOnly };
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

/** `#/claude?tab=&project=`: Claude Code settings, skills, plugins, commands, MCP, hooks and CLAUDE.md. Only the open tab fetches. */
export function ClaudePage({ params }: { params: URLSearchParams }) {
  const tab = parseTab(params.get("tab"));
  const project = parseProject(params.get("project"));
  const readOnly = useWriteStatus().status !== "write";
  const projects = useApi<ClaudeProject[]>("/api/claude/projects");
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Claude Code" icon={Sparkles} description={SUBTITLE} actions={<ProjectPicker projects={projects.data ?? []} value={project} tab={tab} />} />
      {readOnly && <p className="text-xs text-muted-foreground">Read-only dashboard: nothing here can be changed.</p>}
      <ClaudeTabs tab={tab} project={project} />
      <ClaudeTabBody tab={tab} project={project} readOnly={readOnly} />
    </div>
  );
}
