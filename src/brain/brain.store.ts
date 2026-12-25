import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { applyOps, brainProblems } from "./brain.ops.ts";
import {
  BRAIN_FILE_MODE,
  BRAIN_KEY_RE,
  brainFile,
  brainHistoryFile,
  brainMetaFile,
  brainRoot,
  checkBrainKey,
  ensureBrainDir,
} from "./brain.paths.ts";
import { parseBrain, renderBrain } from "./brain.render.ts";
import { BRAIN_SECTIONS, emptyBrain, type Brain, type BrainHistoryLine, type BrainItem,type BrainListRow, type BrainMeta, type BrainView } from "./brain.types.ts";

/** HTTP-style exit code on the CliError for a stale etag (the API maps it to 412). */
export const BRAIN_STALE_CODE = 412;
export const BRAIN_HISTORY_DEFAULT_LIMIT = 50;

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isEnoent = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";

/** Text of `path`, or null when it doesn't exist. */
function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw new Error(`read ${path}: ${msg(err)}`, { cause: err });
  }
}

/** Atomic write: tmp file (0600) then rename. */
function writeAtomic(key: string, path: string, text: string): void {
  ensureBrainDir(key);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text, { mode: BRAIN_FILE_MODE });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write ${path}: ${msg(err)}`, { cause: err });
  }
}

export const brainEtag = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/** Monday (UTC, YYYY-MM-DD) of the week holding `now`. */
export function weekStartOf(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

export const defaultMeta = (now = new Date()): BrainMeta => ({ version: 1, offsets: {}, costWeek: { weekStart: weekStartOf(now), usd: 0 } });

/** meta.json with defaults filled in; a missing file reads as defaults, a broken one throws. */
export function readMeta(key: string): BrainMeta {
  const path = brainMetaFile(key);
  const text = readOrNull(path);
  if (text === null) return defaultMeta();
  let v: Partial<BrainMeta>;
  try {
    v = JSON.parse(text) as Partial<BrainMeta>;
  } catch (err) {
    throw new Error(`invalid brain meta JSON in ${path}: ${msg(err)}`, { cause: err });
  }
  if (v?.version !== 1) throw new Error(`unsupported brain meta version in ${path}: ${JSON.stringify(v?.version)}`);
  const base = defaultMeta();
  return {
    ...v,
    version: 1,
    offsets: v.offsets && typeof v.offsets === "object" ? v.offsets : {},
    costWeek: v.costWeek && typeof v.costWeek.usd === "number" ? v.costWeek : base.costWeek,
  };
}

export const writeMeta = (key: string, meta: BrainMeta) => writeAtomic(key, brainMetaFile(key), `${JSON.stringify(meta, null, 2)}\n`);

function readBrainText(key: string): { brain: Brain; etag: string; updatedAt: string | null } {
  const path = brainFile(key);
  const text = readOrNull(path);
  if (text === null) return { brain: emptyBrain(), etag: brainEtag(renderBrain(emptyBrain())), updatedAt: null };
  return { brain: parseBrain(text), etag: brainEtag(text), updatedAt: statSync(path).mtime.toISOString() };
}

/** The brain of project `key`; a missing brain has empty sections. The etag hashes the file as it is on disk. */
export function readBrain(key: string): BrainView {
  checkBrainKey(key);
  const { brain, etag, updatedAt } = readBrainText(key);
  const meta = readMeta(key);
  delete meta.failure?.transcriptPath; // the view goes to the page; writers read the file with readMeta
  return { key, ...(meta.cwd ? { cwd: meta.cwd } : {}), ...brain, etag, updatedAt, meta };
}

/**
 * Writes the whole brain atomically (tmp + rename, 0600) if the file still has `expectedEtag`; a stale etag throws
 * CliError 412 ("conflict"), a brain over the caps throws CliError ("invalid").
 * `line` goes to the history first: what rolls out of the brain is in the archive before it leaves brain.md, whatever
 * fails between (a line whose write failed only repeats notes that are still live).
 * ponytail: the check and the rename aren't locked; the host is the only writer and serializes brain writes.
 */
export function writeBrain(key: string, brain: Brain, expectedEtag: string, line?: BrainHistoryLine): BrainView {
  const current = readBrainText(key);
  if (current.etag !== expectedEtag) throw new CliError(`brain ${key} changed since it was read; reload and try again`, BRAIN_STALE_CODE, "conflict");
  const problems = brainProblems(brain, current.brain);
  if (problems.length) throw new CliError(`brain ${key} is over its limits: ${problems.slice(0, 5).join("; ")}`);
  const maxId = Math.max(0, ...BRAIN_SECTIONS.flatMap((s) => brain.sections[s].map((i) => Number(i.id.slice(1)))));
  if (line) appendHistory(key, line);
  writeAtomic(key, brainFile(key), renderBrain({ seq: Math.max(brain.seq || 0, maxId), sections: brain.sections }));
  return readBrain(key);
}

/** Appends one line to history.jsonl (0600). */
export function appendHistory(key: string, line: BrainHistoryLine): void {
  ensureBrainDir(key);
  const path = brainHistoryFile(key);
  try {
    appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: BRAIN_FILE_MODE });
  } catch (err) {
    throw new Error(`append brain history ${path}: ${msg(err)}`, { cause: err });
  }
}

/**
 * The newest `limit` history lines, newest first. A torn or broken line is skipped (an append can be cut by a crash).
 * ponytail: reads the whole file; tail-read it once histories get large.
 */
export function readHistory(key: string, limit = BRAIN_HISTORY_DEFAULT_LIMIT): BrainHistoryLine[] {
  const text = readOrNull(brainHistoryFile(key)) ?? "";
  const out: BrainHistoryLine[] = [];
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0 && out.length < Math.max(0, limit); i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as BrainHistoryLine);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      // a torn last line from a crash mid-append: not a history entry, skip it
    }
  }
  return out;
}

/** Why a manager may not undo `line`; null when it may: the owner's lines, and any note the owner wrote or pinned, stay the owner's. */
function ownersLine(line: BrainHistoryLine, brain: Brain): string | null {
  // A manager's own undo carries its session; one without is the owner's.
  if (line.source === "owner" || (line.source === "restore" && !line.session)) return "only the owner can undo the owner's change";
  const owners = (i: BrainItem | undefined) => i && (i.src === "owner" || i.pinned);
  for (const op of line.inverse ?? []) {
    const id = op.op === "restore" ? op.item.id : op.op === "add" ? undefined : op.id;
    const section = BRAIN_SECTIONS.find((s) => brain.sections[s].some((i) => i.id === id));
    const live = section && brain.sections[section].find((i) => i.id === id);
    if (op.op === "pin" || owners(live) || (op.op === "restore" && owners(op.item))) return "only the owner can change a note the owner wrote or pinned";
    if (section === "decisions") return "only the owner can change a decision";
  }
  return null;
}

/**
 * Undoes the history line with `ts` by applying its inverse as source `owner`, and records a `restore` line (which can
 * itself be undone). 404 when no such line, 409 when it has nothing to undo or none of it still applies. `session` = a
 * manager asks: refused when it would touch what is the owner's.
 */
export function undo(key: string, ts: string, now = new Date(), session?: string): BrainView {
  const line = readHistory(key, Number.MAX_SAFE_INTEGER).find((l) => l.ts === ts);
  if (!line) throw new CliError(`no brain history entry at ${ts}`, 1, "not_found");
  if (!line.inverse?.length) throw new CliError(`brain history entry ${ts} has nothing to undo`, 1, "conflict");
  const current = readBrain(key);
  const refused = session ? ownersLine(line, current) : null;
  if (refused) throw new CliError(refused, 1, "conflict");
  const at = now.toISOString();
  const res = applyOps(current, line.inverse, { source: "owner", now: at });
  if (!res.applied.length) throw new CliError(`brain history entry ${ts} can't be undone: ${res.rejected[0]?.reason ?? "no change"}`, 1, "conflict");
  return writeBrain(key, res.brain, current.etag,
    { ts: at, source: "restore", ...(session ? { session } : {}), undoes: ts, ops: res.applied, inverse: res.inverse, ...(res.rolled.length ? { rolled: res.rolled } : {}) });
}

/** Every project with a brain.md: key, cwd (from meta), last write and item counts; newest first. */
export function listBrains(): BrainListRow[] {
  let names: string[];
  try {
    names = readdirSync(brainRoot());
  } catch (err) {
    if (isEnoent(err)) return [];
    throw new Error(`list brains ${brainRoot()}: ${msg(err)}`, { cause: err });
  }
  const rows: BrainListRow[] = [];
  for (const key of names.filter((n) => BRAIN_KEY_RE.test(n))) {
    const { brain, updatedAt } = readBrainText(key);
    if (updatedAt === null) continue;
    const cwd = readMeta(key).cwd;
    const counts = Object.fromEntries(BRAIN_SECTIONS.map((s) => [s, brain.sections[s].length])) as BrainListRow["counts"];
    rows.push({ key, ...(cwd ? { cwd } : {}), updatedAt, counts });
  }
  return rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}
