import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { installedSkillNames } from "../server/agents.skills.api.ts";
import type { AgentFile } from "./agentfile.parse.ts";

const names = (list: string | undefined): string[] => (list ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/** Export note for preloaded skills the file does not carry (only the skill named like the agent is bundled); undefined when none. */
export function notIncludedNote(skills: unknown, name: string, bundled: boolean): string | undefined {
  const left = Array.isArray(skills) ? skills.filter((s): s is string => typeof s === "string" && !(bundled && s === name)) : [];
  return left.length ? `Not included: ${left.join(", ")}. The receiver needs these skills installed.` : undefined;
}

/** Skills the agent preloads that neither the file carries nor this machine has in ~/.claude/skills. */
export async function missingSkills(file: AgentFile, slug?: string): Promise<string[]> {
  const wanted = names(frontmatterMap(file.agent.content).skills);
  if (!wanted.length) return [];
  const have = new Set(await installedSkillNames());
  const carried = file.files.length ? new Set([file.name, slug]) : new Set<string | undefined>();
  return wanted.filter((s) => !have.has(s) && !carried.has(s));
}
