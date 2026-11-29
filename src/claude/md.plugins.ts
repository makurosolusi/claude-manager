import { isAbsolute, join } from "node:path";
import { pluginsRoot } from "../app.paths.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import { localSettingsPath, projectSettingsPath, userSettingsPath } from "./claude.paths.ts";
import { MAX_SETTINGS_BYTES } from "./settings.write.ts";
import { isWithin, readTextCapped, realPathOf } from "./text.file.ts";

// Settings files and enabled plugin roots behind the skills and commands tabs (split out of md.catalog.ts for its line limit).

export const MAX_PLUGINS = 100;

export interface PluginRoot { id: string; name: string; installPath: string }
type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** The file's parsed JSON object; {} when it is missing, too large or not an object (the Settings tab shows those errors). */
export async function readJsonObject(path: string, maxBytes = MAX_SETTINGS_BYTES): Promise<Obj> {
  try {
    const text = await readTextCapped(path, maxBytes);
    const parsed: unknown = text === undefined ? {} : JSON.parse(text);
    return isObj(parsed) ? parsed : {};
  } catch {
    return {}; // unreadable or broken JSON: this tab lists what it can; /api/claude/settings reports the error row
  }
}

/** user, project and local settings objects, lowest precedence first (managed files are not needed here). */
export async function settingsObjects(project: ClaudeProject | null): Promise<Obj[]> {
  const paths = [userSettingsPath(), ...(project ? [projectSettingsPath(project.root), localSettingsPath(project.root)] : [])];
  return Promise.all(paths.map((p) => readJsonObject(p)));
}

/** Enabled plugins (merged `enabledPlugins`, a later file wins) with the installPath of the entry for this project; shape read defensively. */
export async function enabledPluginRoots(project: ClaudeProject | null): Promise<PluginRoot[]> {
  const enabled = new Map<string, boolean>();
  for (const s of await settingsObjects(project)) {
    if (isObj(s.enabledPlugins)) for (const [id, v] of Object.entries(s.enabledPlugins)) if (typeof v === "boolean") enabled.set(id, v);
  }
  const plugins = (await readJsonObject(join(pluginsRoot(), "installed_plugins.json"))).plugins;
  const out: PluginRoot[] = [];
  for (const [id, v] of Object.entries(isObj(plugins) ? plugins : {})) {
    if (!enabled.get(id) || out.length >= MAX_PLUGINS) continue;
    const entries = (Array.isArray(v) ? v : [v]).filter(isObj).filter((e) => typeof e.installPath === "string");
    const fit = entries.find((e) => e.scope === "user" || (project && e.projectPath === project.root)) ?? entries[0];
    if (!fit) continue;
    const installPath = fit.installPath as string;
    if (!insidePluginsRoot(installPath)) {
      console.warn(`dashboard: claude plugins: ${id} has an installPath outside the plugins dir; ignored`);
      continue;
    }
    out.push({ id, name: id.split("@")[0]!, installPath });
  }
  return out;
}

/** installPath becomes a read root, so it must really be under pluginsRoot() (`"/"` or a link out would serve anything). */
function insidePluginsRoot(installPath: string): boolean {
  try {
    return isAbsolute(installPath) && isWithin(pluginsRoot(), realPathOf(installPath));
  } catch (err) {
    if (err instanceof Error) return false; // a link loop or unreadable path can't be checked, so it is not a root
    throw err;
  }
}
