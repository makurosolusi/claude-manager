import { readFileSync } from "node:fs";
import { join } from "node:path";
import { brainDir, brainRoot } from "./brain.paths.ts";
import { approvalOf } from "./brain.profile.ts";
import { brainEtag } from "./brain.store.ts";
import { emptyGlobal, type GlobalBrain, type MemoryItem, type UsageMap } from "./brain.memory.types.ts";

// The read half of the global brain store, with no owner-words lookup: that lookup reads the task inbox with bun:sqlite,
// and the hooks (they run on every tool call) read global notes through here, so they must not load it. The store
// (brain.global.store.ts) adds the lookup on top for the host and the CLI.

export const globalFile = () => join(brainRoot(), "_global.json");
export const usageFile = (key: string) => join(brainDir(key), "usage.json");
// Global use counts live apart from `_global.json`, so a search never changes the global etag.
export const globalUsageFile = () => join(brainRoot(), "_global.usage.json");

export const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

const parse = <T>(path: string, text: string): T => {
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${msg(err)}`, { cause: err });
  }
};

/** The global brain as stored (no usage overlay) and the etag of its file; a missing file is empty. */
export function readRaw(): { brain: GlobalBrain; etag: string } {
  const text = readOrNull(globalFile());
  if (text === null) return { brain: emptyGlobal(), etag: brainEtag("") };
  const v = parse<Partial<GlobalBrain>>(globalFile(), text);
  if (v?.version !== 1) throw new Error(`unsupported global brain version in ${globalFile()}: ${JSON.stringify(v?.version)}`);
  const list = (x: unknown): MemoryItem[] => (Array.isArray(x) ? x : []);
  return { brain: { version: 1, seq: Number(v.seq) || 0, items: list(v.items), candidates: list(v.candidates), archived: list(v.archived), expired: list(v.expired) }, etag: brainEtag(text) };
}

/** Global usage; missing = none. */
export const readGlobalUsage = (): UsageMap => {
  const text = readOrNull(globalUsageFile());
  return text === null ? {} : parse<UsageMap>(globalUsageFile(), text);
};

/** Usage of one project's notes; missing = none. */
export const readUsage = (key: string): UsageMap => {
  const text = readOrNull(usageFile(key));
  return text === null ? {} : parse<UsageMap>(usageFile(key), text);
};

/** Each global note with its approval and use count overlaid (usage never changes the etag). */
export function withUsage(r: { brain: GlobalBrain; etag: string }): { brain: GlobalBrain; etag: string } {
  const usage = readGlobalUsage();
  for (const i of r.brain.items) Object.assign(i, { approval: approvalOf(i), uses: usage[i.id]?.uses ?? 0, ...(usage[i.id]?.lastUsedAt ? { lastUsedAt: usage[i.id]!.lastUsedAt } : {}) });
  return r;
}

/**
 * The global brain as stored, with usage overlaid, but without the owner-words upgrade of legacy notes and candidates:
 * for the hooks. A legacy note shows as unverified here until a host or CLI read stores its upgrade.
 */
export const readGlobalPlain = (): { brain: GlobalBrain; etag: string } => withUsage(readRaw());

/** The global brain from `read` for a summary, or null (noted on stderr) when it can't be read: a summary goes out without it. */
export function globalOrNull(read: () => { brain: GlobalBrain } = readGlobalPlain): GlobalBrain | null {
  try {
    return read().brain;
  } catch (err) {
    process.stderr.write(`claude-manager brain: global notes skipped (${(err as Error).message})\n`);
    return null;
  }
}
