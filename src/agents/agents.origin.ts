import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { enabledPluginRoots, isObj, settingsObjects } from "../claude/md.plugins.ts";
import { parseAgentFile, type ParsedAgentFile } from "./agent.frontmatter.ts";

// Who an agent file belongs to: the plugin or repository it comes from, and the agents Claude Code's own settings block.

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILES_PER_PLUGIN = 100;
/**
 * Deny rule for every subagent. Claude Code documents `permissions.deny: ["Agent(name)"]` for built-in and custom agents
 * (https://code.claude.com/docs/en/sub-agents, checked 2026-11-30). It is only read here: `permissions` is outside the
 * settings page's write allowlist (EDITABLE_KEYS) and Protection owns that list, so the dashboard offers no switch.
 */
const DENY_ALL = "Agent";

export interface PluginAgent { name: string; plugin: string; path: string; file: ParsedAgentFile }

/** Repository folder name of a `<repo>/.claude/agents/x.md` file. */
export const repoOf = (path: string): string => basename(dirname(dirname(dirname(path))));

/**
 * Agents of the plugins enabled in the user settings; an unreadable folder or file is skipped with a warning.
 * ponytail: top level of `agents/` only; add subfolders (`plugin:folder:name`) when a plugin in use has them.
 */
export async function pluginAgents(warnings: string[]): Promise<PluginAgent[]> {
  const out: PluginAgent[] = [];
  for (const p of await enabledPluginRoots(null)) {
    const dir = join(p.installPath, "agents");
    let files: string[];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort().slice(0, MAX_FILES_PER_PLUGIN);
    } catch (err) {
      if (!["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) warnings.push(`${dir} skipped: cannot read it (${(err as Error).message})`);
      continue;
    }
    for (const f of files) {
      const path = join(dir, f);
      try {
        if (Bun.file(path).size > MAX_FILE_BYTES) continue;
        const file = parseAgentFile(await Bun.file(path).text());
        out.push({ name: `${p.name}:${file.meta.name ?? f.slice(0, -3)}`, plugin: p.name, path, file });
      } catch (err) {
        warnings.push(`${path} skipped: cannot read it (${(err as Error).message})`);
      }
    }
  }
  return out;
}

/** True for an agent the user's settings block with `permissions.deny: ["Agent(name)"]` (or every agent, with `Agent`). */
export async function deniedAgents(): Promise<(name: string) => boolean> {
  const rules = new Set<unknown>();
  for (const s of await settingsObjects(null)) {
    const deny = isObj(s.permissions) ? s.permissions.deny : undefined;
    if (Array.isArray(deny)) deny.forEach((d) => rules.add(d));
  }
  return (name) => rules.has(DENY_ALL) || rules.has(`Agent(${name})`);
}
