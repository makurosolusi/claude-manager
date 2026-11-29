import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { claudeDir, pluginsRoot } from "../app.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import type { ClaudeProject, MdEntry } from "../server/claude.types.ts";
import { MAX_ANCESTOR_LEVELS, localSettingsPath, projectSettingsPath, userSettingsPath } from "./claude.paths.ts";
import { OUTSIDE_FLAG, readableFile } from "./memory.read.ts";
import { MAX_MD_EDIT_BYTES } from "./memory.write.ts";
import { maskText } from "./secret.mask.ts";
import { MAX_SETTINGS_BYTES } from "./settings.write.ts";
import { countLines, isWithin, readTextCapped, realPathOf } from "./text.file.ts";

// Skills and commands Claude Code would load (PLAN/17 §2, §5): user, project (cwd and parents up to the repo root) and
// enabled plugins. Writes: skillOverrides (claude.ext.api.ts) and user/project file edits (md.write.ts).

/** Entries per tab; the walk stops here. */
export const MAX_MD_ENTRIES = 500;
export const MAX_PLUGINS = 100;
const SKILL_DEPTH = 1;
const COMMAND_DEPTH = 3;
const HEAD_BYTES = 4096;
/** Skill and command files over this are listed without a line count (same cap as the memory view). */
const MAX_LINES_BYTES = 256 * 1024;
const ID_CHARS = 16;
const SKILL_FILE = "SKILL.md";
const home = () => process.env.HOME || homedir();

export interface PluginRoot { id: string; name: string; installPath: string }
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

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

const display = (p: string) => (p.startsWith(`${home()}/`) ? `~${p.slice(home().length)}` : p);
const idOf = (path: string) => sha256(path).slice(0, ID_CHARS);

/** Project `.claude/<sub>` dirs from the cwd up to the repo root (at most MAX_ANCESTOR_LEVELS), nearest first. */
function projectDirs(project: ClaudeProject, sub: string): string[] {
  const out: string[] = [];
  let dir = project.cwd;
  for (let i = 0; i < MAX_ANCESTOR_LEVELS; i++) {
    out.push(join(dir, ".claude", sub));
    if (dir === project.root || dirname(dir) === dir || relative(project.root, dir).startsWith("..")) break;
    dir = dirname(dir);
  }
  return out;
}

const kids = (dir: string) => readdir(dir).then((n) => n.sort(), () => [] as string[]);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);

/** Flags worth a badge, from the frontmatter keys Claude Code documents. */
function flagsOf(fm: Record<string, string>): string[] {
  const flags: string[] = [];
  if (fm["disable-model-invocation"] === "true") flags.push("manual-only");
  if (fm["user-invocable"] === "false") flags.push("model-only");
  if (fm["allowed-tools"]) flags.push("tools");
  if (fm.context === "fork") flags.push("fork");
  if (fm.hooks !== undefined) flags.push("hooks");
  if (fm.paths) flags.push("path-scoped");
  if (fm.model) flags.push("model");
  return flags;
}

interface Found { path: string; name: string }

async function findSkills(dir: string): Promise<Found[]> {
  const out: Found[] = [];
  for (const n of await kids(dir)) if (await isFile(join(dir, n, SKILL_FILE))) out.push({ path: join(dir, n, SKILL_FILE), name: n });
  return out;
}

/** `a/b.md` is `a:b`; depth counts directories below `dir`. */
async function findCommands(dir: string, prefix = "", depth = 0): Promise<Found[]> {
  const out: Found[] = [];
  for (const n of await kids(dir)) {
    const p = join(dir, n);
    if (n.endsWith(".md") && (await isFile(p))) out.push({ path: p, name: prefix + n.slice(0, -3) });
    else if (depth < COMMAND_DEPTH && !n.startsWith(".") && (await isDir(p))) out.push(...(await findCommands(p, `${prefix}${n}:`, depth + 1)));
  }
  return out;
}

async function describe(f: Found, kind: "skill" | "command", scope: MdEntry["scope"], plugin?: string): Promise<MdEntry> {
  const file = Bun.file(f.path);
  const whole = file.size <= MAX_LINES_BYTES ? await file.text() : undefined;
  const head = whole?.slice(0, HEAD_BYTES) ?? (await file.slice(0, HEAD_BYTES).text());
  const fm = frontmatterMap(head);
  const body = head.replace(/^---[\s\S]*?\n---\s*/, "").split("\n").find((l) => l.trim() && !l.startsWith("#"));
  const description = fm.description || body?.trim() || null;
  // PUT /file edits user and project files that fit the edit cap and needed no masking (the served text must round-trip).
  const editable = (scope === "user" || scope === "project") && whole !== undefined && file.size <= MAX_MD_EDIT_BYTES && !maskText(whole, { prose: true }).masked;
  return {
    id: idOf(f.path), kind, name: plugin ? `${plugin}:${f.name}` : f.name, scope, plugin, path_display: display(f.path), bytes: file.size,
    lines: countLines(whole), description: description === null ? null : maskText(description, { prose: true }).text, flags: flagsOf(fm), editable,
  };
}

/** A row for a file outside the allowed roots: nothing of it is read, so no description, size or line count. */
const outside = (f: Found, kind: "skill" | "command", scope: MdEntry["scope"], plugin?: string): MdEntry => ({
  id: idOf(f.path), kind, name: plugin ? `${plugin}:${f.name}` : f.name, scope, plugin, path_display: display(f.path), bytes: 0, lines: 0,
  description: null, flags: [OUTSIDE_FLAG], editable: false,
});

async function collect(kind: "skill" | "command", project: ClaudeProject | null): Promise<MdEntry[]> {
  const sub = kind === "skill" ? "skills" : "commands";
  const find = (d: string) => (kind === "skill" ? findSkills(d) : findCommands(d));
  const sources: { dir: string; scope: MdEntry["scope"]; plugin?: string }[] = [];
  sources.push({ dir: join(claudeDir(), sub), scope: "user" });
  for (const dir of project ? projectDirs(project, sub) : []) sources.push({ dir, scope: "project" });
  const plugins = await enabledPluginRoots(project);
  for (const p of plugins) sources.push({ dir: join(p.installPath, sub), scope: "plugin", plugin: p.name });
  // Same roots as GET /file (file.resolve.ts): a file whose real path is elsewhere is listed but never read.
  const roots = [claudeDir(), ...(project ? [project.root, project.cwd] : []), ...plugins.map((p) => p.installPath)];
  const out: MdEntry[] = [];
  const seen = new Set<string>();
  for (const s of sources) {
    for (const f of await find(s.dir)) {
      if (out.length >= MAX_MD_ENTRIES) return out;
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      out.push(readableFile(f.path, roots) ? await describe(f, kind, s.scope, s.plugin) : outside(f, kind, s.scope, s.plugin));
    }
  }
  return out;
}

/** `skillOverrides` merged user < project < local; plugin skills are never overridden by it. */
async function overrides(project: ClaudeProject | null): Promise<Record<string, string>> {
  const merged: Record<string, string> = {};
  for (const s of await settingsObjects(project)) {
    if (isObj(s.skillOverrides)) for (const [k, v] of Object.entries(s.skillOverrides)) if (typeof v === "string") merged[k] = v;
  }
  return merged;
}

/** Skills with their `skillOverrides` state (user and project skills only). */
export async function listSkills(project: ClaudeProject | null): Promise<MdEntry[]> {
  const [rows, over] = await Promise.all([collect("skill", project), overrides(project)]);
  return rows.map((r) => (r.scope === "plugin" || !Object.hasOwn(over, r.name) ? r : { ...r, override: over[r.name] }));
}

/** Commands (view-only), `a/b.md` namespaced as `a:b`. */
export const listCommands = (project: ClaudeProject | null): Promise<MdEntry[]> => collect("command", project);
