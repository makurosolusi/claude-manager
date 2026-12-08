import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface LogFile {
  path: string;
  sessionId: string;
  /** Set for subagent transcripts (…/<session>/subagents/[workflows/<wf>/]agent-<id>.jsonl). */
  agentId: string | null;
}

/** Backstop: a full re-glob at least this often, for a file added between a directory's readdir and its stat. */
export const REGLOB_MS = 60_000;
/** A directory changed this recently before a listing may change again within the same timestamp tick, so that listing is not trusted (git's "racy timestamp" rule). */
export const RACY_MS = 2_000;
const ABSENT = -1;
const listings = new Map<string, { at: number; dirs: Map<string, number>; files: LogFile[] }>();
const mtimeOf = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? ABSENT;

/**
 * Every transcript under ~/.claude/projects: <project>/<session>.jsonl plus nested subagent files. The sync tick calls this
 * every 5 s, so the last listing is reused while no directory a new transcript could land in changed its mtime (a new
 * entry always bumps its parent's mtime); appends to known files are caught by ingest's own per-file stat.
 */
export async function listLogFiles(root: string, now = Date.now()): Promise<LogFile[]> {
  const prev = listings.get(root);
  // A dir whose mtime is within RACY_MS of the listing may have changed again under the same mtime (coarse NTFS/ext4 clocks), e.g. an Undo right after a delete: list it again.
  if (prev && now - prev.at < REGLOB_MS && [...prev.dirs].every(([d, m]) => mtimeOf(d) === m && m < prev.at - RACY_MS)) return prev.files;
  const dirs = new Map([[root, mtimeOf(root)]]);
  const watch = (dir: string) => dirs.has(dir) || dirs.set(dir, mtimeOf(dir));
  const files: LogFile[] = [];
  for await (const rel of new Bun.Glob("**/*.jsonl").scan({ cwd: root, onlyFiles: true })) {
    const parts = rel.split(process.platform === "win32" ? /[\\/]/ : "/"); // Bun.Glob yields `\` on Windows; on Unix `\` is a name character
    const path = join(root, rel);
    if (parts.length === 2) {
      files.push({ path, sessionId: basename(rel, ".jsonl"), agentId: null });
      // The project dir, and the session dir chain its subagent transcripts appear in (ABSENT until created).
      const session = join(root, parts[0]!, basename(rel, ".jsonl"));
      for (const d of [dirname(path), session, join(session, "subagents"), join(session, "subagents", "workflows")]) watch(d);
      continue;
    }
    const agent = /^agent-(.+)\.jsonl$/.exec(parts.at(-1)!);
    if (agent && parts[2] === "subagents") {
      files.push({ path, sessionId: parts[1]!, agentId: agent[1]! });
      watch(dirname(path));
    }
  }
  // Main files first, so a session's cwd comes from its own transcript rather than a subagent worktree.
  files.sort((a, b) => Number(a.agentId !== null) - Number(b.agentId !== null));
  listings.set(root, { at: now, dirs, files });
  return files;
}

const CHUNK_BYTES = 8 * 1024 * 1024;
const NEWLINE = 0x0a;

/**
 * Feeds complete lines in [start, end) to onLine and returns the offset after the last newline.
 * A trailing line without "\n" is still being written, so it is left for the next sync.
 */
export async function readLines(path: string, start: number, end: number, onLine: (line: string) => void): Promise<number> {
  const file = Bun.file(path);
  const decoder = new TextDecoder();
  let offset = start;
  let size = CHUNK_BYTES;
  while (offset < end) {
    const bytes = await file.slice(offset, Math.min(end, offset + size)).bytes();
    const nl = bytes.lastIndexOf(NEWLINE);
    if (nl === -1) {
      if (offset + bytes.length >= end) break;
      size *= 2; // one line longer than the chunk
      continue;
    }
    for (const line of decoder.decode(bytes.subarray(0, nl)).split("\n")) if (line) onLine(line);
    offset += nl + 1;
    size = CHUNK_BYTES;
  }
  return offset;
}
