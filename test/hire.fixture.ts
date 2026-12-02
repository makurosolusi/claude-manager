import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** An enabled user-scope plugin `<name>@mkt` whose `agents/` folder holds `agents` (file name -> text). Returns the agent file paths. */
export function setupPlugin(claude: string, name: string, agents: Record<string, string>): Record<string, string> {
  const dir = join(claude, "plugins", "cache", name);
  rmSync(join(dir, "agents"), { recursive: true, force: true });
  mkdirSync(join(dir, "agents"), { recursive: true });
  const paths: Record<string, string> = {};
  for (const [file, text] of Object.entries(agents)) {
    paths[file] = join(dir, "agents", file);
    writeFileSync(paths[file]!, text);
  }
  writeFileSync(join(claude, "plugins", "installed_plugins.json"), JSON.stringify({ version: 2, plugins: { [`${name}@mkt`]: [{ scope: "user", installPath: dir }] } }));
  const settings = join(claude, "settings.json");
  const prior = existsSync(settings) ? (JSON.parse(readFileSync(settings, "utf8")) as Record<string, unknown>) : {}; // keep the keys install wrote
  writeFileSync(settings, JSON.stringify({ ...prior, enabledPlugins: { [`${name}@mkt`]: true } }));
  return paths;
}

export const AUDITOR = [
  "---", "name: auditor", 'description: "Audits code for risky patterns"', "model: claude-opus-4-1", "tools: Read, Grep, Bash, Foo",
  "color: red", "effort: high", "maxTurns: 12", "skills: lint, scan", "hooks:", "mcpServers:", "permissionMode: bypassPermissions", "weird: 1", "---",
  "You are the auditor. Look hard.",
].join("\n");
