import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { sha256 } from "../storage/json.file.ts";
import type { MdEntry } from "../server/claude.types.ts";
import { MAX_ANCESTOR_LEVELS } from "./claude.paths.ts";
import { MANAGED_SETTINGS_DIRS } from "../policy/policy.managed.ts";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { encodePath } from "../brain/brain.names.ts";
import { displayPath } from "./path.display.ts";
import { maskText } from "./secret.mask.ts";
import { FileChangedError, FileUncheckedError, FileUnreadableError, readPinned, type Judge, type Pin } from "./pinned.read.ts";
import { countLines, FileTooLargeError, isHardLinked, isUserDotfileLink, isUserSkillLink, isWithin, realPathOf } from "./text.file.ts";

// CLAUDE.md files, rules, imports and auto memory Claude Code loads, in load order (PLAN/17 §2, §5, §8). Paths are
// derived here from the cwd and HOME only, never from browser input.

/** A listed file, where it lives and the rule every read of it must pass; `path` never leaves the server. */
export interface MemoryFile { path: string; entry: MdEntry; judge: Judge }

/** Markdown view cap (256 KiB); a bigger file is listed with the `too-large` flag and not followed for imports. */
export const MAX_MD_VIEW_BYTES = 256 * 1024;
export const MAX_MEMORY_ENTRIES = 500;
export const MAX_IMPORT_HOPS = 4;
export const MAX_IMPORT_FILES = 50;
const RULES_DEPTH = 3;
const ID_CHARS = 16;
const DESCRIPTION_CHARS = 120;
const MANAGED_MAC = "/Library/Application Support/ClaudeCode/CLAUDE.md";
const MANAGED_LINUX = "/etc/claude-code/CLAUDE.md";
/** Windows keeps the managed CLAUDE.md next to the managed settings. */
const MANAGED_WIN = `${MANAGED_SETTINGS_DIRS.win32}\\CLAUDE.md`;
/** The managed (organization) CLAUDE.md for `platform`. */
export const managedClaudeMd = (platform: string = process.platform) => (platform === "darwin" ? MANAGED_MAC : platform === "win32" ? MANAGED_WIN : MANAGED_LINUX);
/** `@path` outside code; the path must look like one (a `/` or a `.`), so `@mentions` are skipped. */
const IMPORT_RE = /(?<![\w@/.-])@([~/.\w][^\s]*)/g;
const FENCE_RE = /^\s*(?:```|~~~)/;
const home = () => process.env.HOME || homedir();

const idOf = (path: string) => sha256(path).slice(0, ID_CHARS);
const display = displayPath;
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const kids = (dir: string) => readdir(dir).then((n) => n.sort(), () => [] as string[]);
/** Flag on a canonical file whose real path is outside the allowed roots: listed, never read or served. */
export const OUTSIDE_FLAG = "outside-project";
/** Flags on a file whose read failed while listing: it changed under the read, its permissions refuse it, or it can't be checked. */
export const CHANGED_FLAG = "changed";
export const UNREADABLE_FLAG = "unreadable";
export const UNCHECKED_FLAG = "unchecked";

/** The listing flag for a pinned read's error; undefined for an error that is not about this one file. */
export const readFlag = (err: unknown): string | undefined =>
  err instanceof FileTooLargeError ? "too-large" : err instanceof FileChangedError ? CHANGED_FLAG : err instanceof FileUnreadableError ? UNREADABLE_FLAG
    : err instanceof FileUncheckedError ? UNCHECKED_FLAG : undefined;

/** Claude Code config files by name, wherever they live: never served (their values are host control and secrets). */
const CONFIG_NAME_RE = /^(?:settings(?:\.local)?\.json|managed-settings.*|\.claude\.json|\.mcp\.json)$/;

/**
 * True when the page may read `path`: neither it nor its real path is a secret (isSecretPath), a dotfile or a config file
 * by name; a real path under claudeDir() is markdown (so settings, history.jsonl and transcripts stay on the server); it
 * has one hard link; and it is under one of `roots`. This is what stops `@~/.netrc`, `@~/.claude/settings.json` and links.
 * With `pin` the open descriptor is judged and `path` is not looked up again; every read of content must pass that form.
 */
export function readableFile(path: string, roots: string[], pin?: Pin): boolean {
  try {
    const real = pin?.real ?? realPathOf(path);
    if ([path, real].some((p) => isSecretPath(p) || basename(p).startsWith(".") || CONFIG_NAME_RE.test(basename(p)))) return false;
    if (!real.endsWith(".md") && isWithin(claudeDir(), real)) return false;
    if (pin ? pin.nlink > 1 : isHardLinked(real)) return false;
    return roots.some((r) => isWithin(r, real)) || isUserDotfileLink(path, real) || isUserSkillLink(path, real);
  } catch (err) {
    // A link loop or unreadable path can't be checked, so it is not read; the listing goes on without it.
    if (err instanceof Error) return false;
    throw err;
  }
}

/** The four files PUT /memory may write: user CLAUDE.md, and the project's CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md. */
export function canonicalMemoryPaths(cwd: string | null): string[] {
  const user = join(claudeDir(), "CLAUDE.md");
  return cwd === null ? [user] : [user, join(cwd, "CLAUDE.md"), join(cwd, ".claude", "CLAUDE.md"), join(cwd, "CLAUDE.local.md")];
}

/** `@path` references in a markdown text, skipping fenced blocks and inline code spans. */
export function importsOf(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (FENCE_RE.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    for (const m of line.replace(/`[^`]*`/g, "").matchAll(IMPORT_RE)) {
      const ref = m[1]!.replace(/[.,;:!?)\]]+$/, "");
      if (/[/.]/.test(ref)) out.push(ref);
    }
  }
  return out;
}

/** The text and its size; `flag` says why there is none (see readFlag), no text and no flag = no file. Other failures propagate. */
async function textOf(path: string, judge: Judge): Promise<{ text?: string; bytes: number; flag?: string }> {
  try {
    const text = await readPinned(path, MAX_MD_VIEW_BYTES, judge);
    return { text, bytes: Buffer.byteLength(text ?? "") };
  } catch (err) {
    const flag = readFlag(err);
    if (!flag) throw err;
    return { flag, bytes: err instanceof FileTooLargeError ? err.bytes : 0 };
  }
}

function resolveRef(ref: string, from: string): string {
  if (ref === "~" || ref.startsWith("~/")) return resolve(home(), ref.slice(2));
  return resolve(dirname(from), ref);
}

/**
 * Imports reachable from `roots`, breadth first: at most MAX_IMPORT_HOPS hops, MAX_IMPORT_FILES files, each file once (the
 * cycle stop). A target the lister rejects is neither listed nor read.
 */
async function followImports(roots: Pick<MemoryFile, "path" | "judge">[], l: Lister): Promise<{ path: string; depth: number }[]> {
  const visited = new Set(l.seen);
  const out: { path: string; depth: number }[] = [];
  let frontier = roots;
  for (let depth = 1; depth <= MAX_IMPORT_HOPS && frontier.length > 0; depth++) {
    const next: typeof roots = [];
    for (const from of frontier) {
      const { text } = await textOf(from.path, from.judge);
      if (text === undefined) continue;
      for (const ref of importsOf(text)) {
        const path = resolveRef(ref, from.path);
        if (visited.has(path) || out.length >= MAX_IMPORT_FILES || !l.allowed(path, "project") || !(await isFile(path))) continue;
        visited.add(path);
        out.push({ path, depth });
        next.push({ path, judge: l.judge(path, "project") });
      }
    }
    frontier = next;
  }
  return out;
}

/** `.md` files under `dir`, at most RULES_DEPTH directories deep, as paths relative to `dir`. */
async function walkMd(dir: string, depth = 0, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const n of await kids(dir)) {
    const p = join(dir, n);
    if (n.endsWith(".md") && (await isFile(p))) out.push(prefix + n);
    else if (depth < RULES_DEPTH && !n.startsWith(".") && (await isDir(p))) out.push(...(await walkMd(p, depth + 1, `${prefix}${n}/`)));
  }
  return out;
}

type Spec = Pick<MdEntry, "kind" | "name" | "scope"> & { depth?: number };

class Lister {
  readonly files: MemoryFile[] = [];
  readonly seen = new Set<string>();
  private readonly canonical: Set<string>;
  /** The project (cwd) and claudeDir(): only files whose real path is under one of them are read. */
  readonly roots: string[];
  constructor(cwd: string | null) {
    this.canonical = new Set(canonicalMemoryPaths(cwd));
    this.roots = cwd === null ? [claudeDir()] : [cwd, claudeDir()];
  }

  full() {
    return this.files.length >= MAX_MEMORY_ENTRIES;
  }

  /** Ancestor and managed files are fixed names outside the project: readable only when not a link out of their own dir. */
  allowed(path: string, scope: MdEntry["scope"], pin?: Pin): boolean {
    return readableFile(path, scope === "ancestor" || scope === "managed" ? [dirname(path)] : this.roots, pin);
  }

  judge(path: string, scope: MdEntry["scope"]): Judge {
    return (pin) => this.allowed(path, scope, pin);
  }

  /**
   * Adds one file once; a missing file is listed only when it is canonical (so the page can offer to create it). A file
   * `allowed` rejects is skipped, or for a canonical one listed with OUTSIDE_FLAG and nothing read.
   */
  async add(path: string, spec: Spec): Promise<boolean> {
    if (this.seen.has(path) || this.full()) return false;
    const ok = this.allowed(path, spec.scope);
    if (!ok && !this.canonical.has(path)) return false;
    const judge = this.judge(path, spec.scope);
    if (!ok) {
      this.seen.add(path);
      const entry = { id: idOf(path), ...spec, path_display: display(path), bytes: 0, lines: 0, flags: [OUTSIDE_FLAG], description: null, editable: false };
      this.files.push({ path, entry, judge });
      return true;
    }
    const { text, bytes, flag } = (await isFile(path)) ? await textOf(path, judge) : { text: undefined, bytes: 0, flag: undefined };
    const exists = text !== undefined || flag !== undefined;
    if (!exists && !this.canonical.has(path)) return false;
    this.seen.add(path);
    const masked = text !== undefined && maskText(text, { prose: true }).masked;
    const flags = [...(exists ? [] : ["missing"]), ...(flag ? [flag] : []),...(masked ? ["secret"] : [])];
    const first = text?.split("\n").map((l) => l.replace(/^[#\s]+/, "").trim()).find(Boolean);
    this.files.push({
      path, judge,
      entry: {
        id: idOf(path), ...spec, path_display: display(path), bytes, lines: countLines(text), flags,
        description: first ? maskText(first.slice(0, DESCRIPTION_CHARS), { prose: true }).text : null,
        // Rules are edited through PUT /file (PLAN/18 §9); the canonical CLAUDE.md files through PUT /memory.
        editable: (this.canonical.has(path) || spec.kind === "rule") && !masked && !flag,
      },
    });
    return true;
  }

  async rules(dir: string, scope: "user" | "project") {
    for (const rel of await walkMd(dir)) await this.add(join(dir, rel), { kind: "rule", name: rel, scope });
  }

  /** CLAUDE.md and .claude/CLAUDE.md of one directory; AGENTS.md only when neither exists. */
  async dir(dir: string, scope: "project" | "ancestor") {
    const a = join(dir, "CLAUDE.md");
    const b = join(dir, ".claude", "CLAUDE.md");
    await this.add(a, { kind: "claude-md", name: "CLAUDE.md", scope });
    // At HOME, .claude/CLAUDE.md is the user-scope file, already listed.
    const userDir = dir === home();
    if (!userDir) await this.add(b, { kind: "claude-md", name: ".claude/CLAUDE.md", scope });
    if (!(await isFile(a)) && !(await isFile(b))) await this.add(join(dir, "AGENTS.md"), { kind: "claude-md", name: "AGENTS.md", scope });
  }
}

/** Ancestor directories of `cwd` (including it), root first, at most MAX_ANCESTOR_LEVELS; the walk ends at HOME, never above it. */
function ancestors(cwd: string): string[] {
  const out: string[] = [];
  let dir = cwd;
  for (let i = 0; i < MAX_ANCESTOR_LEVELS; i++) {
    out.push(dir);
    if (dir === home()) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return out.reverse();
}

/**
 * Every memory file in load order: managed, user (CLAUDE.md, rules), ancestors root to cwd, local, project rules, imports,
 * then auto memory. `cwd` null lists the user and managed files only.
 */
export async function listMemoryFiles(cwd: string | null): Promise<MemoryFile[]> {
  const l = new Lister(cwd);
  await l.add(managedClaudeMd(), { kind: "claude-md", name: "CLAUDE.md", scope: "managed" });
  await l.add(join(claudeDir(), "CLAUDE.md"), { kind: "claude-md", name: "CLAUDE.md", scope: "user" });
  await l.rules(join(claudeDir(), "rules"), "user");
  if (cwd !== null) {
    for (const dir of ancestors(cwd)) await l.dir(dir, dir === cwd ? "project" : "ancestor");
    await l.add(join(cwd, "CLAUDE.local.md"), { kind: "claude-md", name: "CLAUDE.local.md", scope: "local" });
    await l.rules(join(cwd, ".claude", "rules"), "project");
  }
  const roots = l.files.filter((f) => !f.entry.flags.some((x) => x === "missing" || x === OUTSIDE_FLAG));
  for (const imp of await followImports(roots, l)) {
    await l.add(imp.path, { kind: "import", name: basename(imp.path), scope: "project", depth: imp.depth });
  }
  if (cwd !== null) {
    // Observed behaviour, not documented: auto memory lives at <config dir>/projects/<encoded cwd>/memory/MEMORY.md, the
    // folder name Claude Code gives the project (every non-alphanumeric character, `\` and `:` on Windows too, as "-").
    const memory = join(claudeDir(), "projects", encodePath(cwd), "memory", "MEMORY.md");
    await l.add(memory, { kind: "memory", name: "MEMORY.md", scope: "user" });
  }
  return l.files;
}

/** The entries of `listMemoryFiles`, as GET /memory answers them. */
export async function listMemory(cwd: string | null): Promise<MdEntry[]> {
  return (await listMemoryFiles(cwd)).map((f) => f.entry);
}
