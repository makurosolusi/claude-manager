import { readdir, stat, type FileHandle } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { frontmatterMap } from "../agents/agent.frontmatter.ts";
import { claudeDir } from "../app.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import type { ClaudeProject, MdEntry } from "../server/claude.types.ts";
import { MAX_ANCESTOR_LEVELS } from "./claude.paths.ts";
import { CHANGED_FLAG, OUTSIDE_FLAG, readableFile, readFlag } from "./memory.read.ts";
import { withPinned } from "./pinned.read.ts";
import { MAX_MD_EDIT_BYTES } from "./memory.write.ts";
import { enabledPluginRoots, isObj, settingsObjects } from "./md.plugins.ts";
import { displayPath } from "./path.display.ts";
import { maskText } from "./secret.mask.ts";
import { countLines, isUserSkillLink } from "./text.file.ts";

// Skills and commands Claude Code would load (PLAN/17 §2, §5): user, project (cwd and parents up to the repo root) and
// enabled plugins. Writes: skillOverrides (claude.ext.api.ts) and user/project file edits (md.write.ts).

/** Entries per tab; the walk stops here. */
export const MAX_MD_ENTRIES = 500;
const SKILL_DEPTH = 1;
const COMMAND_DEPTH = 3;
const HEAD_BYTES = 4096;
/** Skill and command files over this are listed without a line count (same cap as the memory view). */
const MAX_LINES_BYTES = 256 * 1024;
const ID_CHARS = 16;
const SKILL_FILE = "SKILL.md";
const display = displayPath;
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

async function headOf(fh: FileHandle): Promise<string> {
  const buf = Buffer.alloc(HEAD_BYTES);
  const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
  return buf.toString("utf8", 0, bytesRead);
}

/** The row of one file, read pinned; a file that changes under the read or can't be read gets a row with just that flag. */
async function describe(f: Found, roots: string[], kind: "skill" | "command", scope: MdEntry["scope"], plugin?: string): Promise<MdEntry> {
  try {
    const row = await withPinned(f.path, (pin) => readableFile(f.path, roots, pin), async (fh, st, real) => {
      const whole = st.size <= MAX_LINES_BYTES ? await fh.readFile("utf8") : undefined;
      const head = whole?.slice(0, HEAD_BYTES) ?? (await headOf(fh));
      return rowOf(f, { size: st.size, whole, head, linked: isUserSkillLink(f.path, real) }, kind, scope, plugin);
    });
    return row ?? bare(CHANGED_FLAG, f, kind, scope, plugin);
  } catch (err) {
    const flag = readFlag(err);
    if (!flag) throw new Error(`list ${kind} ${f.name}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    return bare(flag, f, kind, scope, plugin);
  }
}

interface ReadMd { size: number; whole: string | undefined; head: string; linked: boolean }

/** A YAML block-scalar header (`>`, `|-`, `>2`…): the value is on the indented lines below it. */
const BLOCK_SCALAR = /^[>|][+-]?\d?[+-]?$/;

/**
 * The row description: frontmatter `description` (a `>`/`|` block folded into one line), else the first body line
 * that is not a heading. Null when there is neither.
 */
export function mdDescription(head: string, fm: Record<string, string> = frontmatterMap(head)): string | null {
  let desc = fm.description ?? "";
  if (BLOCK_SCALAR.test(desc)) {
    const lines = head.split(/\r?\n/);
    const at = lines.findIndex((l) => /^description:/.test(l));
    const block: string[] = [];
    for (const l of lines.slice(at + 1)) {
      if (l.trim() && !/^\s/.test(l)) break; // the next key (or the closing ---) ends the block
      block.push(l.trim());
    }
    desc = block.filter(Boolean).join(" ");
  }
  const body = head.replace(/^---[\s\S]*?\n---\s*/, "").split("\n").find((l) => l.trim() && !l.startsWith("#"));
  return desc.trim() || body?.trim() || null;
}

function rowOf(f: Found, { size, whole, head, linked }: ReadMd, kind: "skill" | "command", scope: MdEntry["scope"], plugin?: string): MdEntry {
  const fm = frontmatterMap(head);
  const description = mdDescription(head, fm);
  // PUT /file edits user and project files that fit the edit cap and needed no masking (the served text must round-trip).
  const editable = (scope === "user" || scope === "project") && whole !== undefined && size <= MAX_MD_EDIT_BYTES && !maskText(whole, { prose: true }).masked
    && !linked; // a skill linked in from ~/.agents etc. is view-only
  return {
    id: idOf(f.path), kind, name: plugin ? `${plugin}:${f.name}` : f.name, scope, plugin, path_display: display(f.path), bytes: size,
    lines: countLines(whole), description: description === null ? null : maskText(description, { prose: true }).text, flags: flagsOf(fm), editable,
  };
}

/** A row for a file that was not read (outside the allowed roots, or the read failed): no description, size or line count. */
const bare = (flag: string, f: Found, kind: "skill" | "command", scope: MdEntry["scope"], plugin?: string): MdEntry => ({
  id: idOf(f.path), kind, name: plugin ? `${plugin}:${f.name}` : f.name, scope, plugin, path_display: display(f.path), bytes: 0, lines: 0,
  description: null, flags: [flag], editable: false,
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
      out.push(readableFile(f.path, roots) ? await describe(f, roots, kind, s.scope, s.plugin) : bare(OUTSIDE_FLAG, f,kind, s.scope, s.plugin));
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
