import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { safeRealpath } from "./fs.safe.ts";
import { basename, join, parse } from "node:path";
import { CliError } from "../cli.error.ts";
import { appDir } from "../app.paths.ts";
import { checkCwd } from "./manager.spawn.ts";
import { findGit, Shadow, type Runner, bunRunner, type GitProbe } from "./shadow.git.ts";
import { Ledger, entryOf, type LedgerRow } from "./shadow.ledger.ts";
import type { ChangeEntry, ChangeKind } from "./shadow.types.ts";

export interface EntryMeta { id: string; kind: ChangeKind; managerId: string | null; turnId: string | null; undoOf?: string; by?: string; label?: string }
/** A before-snapshot waiting for its after-snapshot. */
export interface Begun { meta: EntryMeta; before: string; at: string }

/** The real path of a project folder, looked at through fs.safe; 400 for a bad or unanswering cwd, home or `/`. */
export async function rootOf(cwd: string): Promise<string> {
  await checkCwd(cwd);
  const [real, home] = await Promise.all([safeRealpath(cwd), safeRealpath(process.env.HOME || homedir())]);
  if (!real.ok) throw new CliError(`changes: cannot resolve ${cwd} (${real.reason})`);
  // parse().root: "/" on Unix, a drive root (D:\) on Windows.
  if (parse(real.value).root === real.value || (home.ok && real.value === home.value)) throw new CliError("changes: the home folder and / are not projects");
  return real.value;
}

/** One project's shadow repo and ledger, plus the entry lifecycle every writer (turns, workers, marks, undo) shares. */
export class Project {
  /** Ids of entries that are open right now in this process; an `open` row not in here is a leftover of an earlier run. */
  private readonly live = new Set<string>();
  constructor(readonly shadow: Shadow, readonly ledger: Ledger, private readonly log: (m: string) => void, private readonly now: () => Date) {}

  private row(m: EntryMeta, state: ChangeEntry["state"], p: Partial<LedgerRow> = {}): LedgerRow {
    return { ...m, at: this.now().toISOString(), state, files: [], added: 0, removed: 0, before: null, after: null, ...p };
  }

  /** The before-snapshot only; no row yet, so a late one can be dropped (`untracked`). */
  async begin(meta: EntryMeta): Promise<Begun> {
    return { meta, before: await this.shadow.snap(), at: this.now().toISOString() };
  }

  /** Records `b` as open. */
  open(b: Begun): ChangeEntry {
    this.live.add(b.meta.id);
    const r = this.row(b.meta, "open", { before: b.before, at: b.at });
    this.ledger.append(r);
    return entryOf(r);
  }

  /** Records an entry whose changes were not tracked (snapshot late or failed). */
  untracked(meta: EntryMeta): ChangeEntry {
    const r = this.row(meta, "untracked");
    this.ledger.append(r);
    return entryOf(r);
  }

  /** After-snapshot, file stats, row. Never throws: a failed snapshot closes the entry as `untracked`. */
  async finish(b: Begun): Promise<ChangeEntry> {
    try {
      const after = await this.shadow.snap();
      const files = await this.shadow.changes(b.before, after);
      const r = this.row(b.meta, "done", { before: b.before, after, files, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) });
      this.ledger.append(r);
      return entryOf(r);
    } catch (err) {
      this.log(`changes ${b.meta.id}: closing the entry failed: ${(err as Error).message}`);
      return this.untracked(b.meta);
    } finally {
      this.live.delete(b.meta.id);
    }
  }

  /** All rows, newest first; a stale `open` row reads as `untracked`. */
  rows(): LedgerRow[] {
    return this.ledger.all().map((r) => (r.state === "open" && !this.live.has(r.id) ? { ...r, state: "untracked" as const } : r));
  }
}

export interface ProjectsDeps { home?: string; run?: Runner; probe?: GitProbe; log?: (m: string) => void; now?: () => Date }

/** Projects by real root. `get` is null while git is missing (never started then, see `findGit`). */
export class Projects {
  private readonly by = new Map<string, Project>();
  constructor(private readonly d: ProjectsDeps = {}) {}

  async get(cwd: string): Promise<Project | null> {
    const root = await rootOf(cwd);
    const have = this.by.get(root);
    if (have) return have;
    const run = this.d.run ?? bunRunner;
    const git = await findGit({ run, ...this.d.probe });
    if (!git) return null;
    const dir = join(this.d.home ?? join(appDir(), "workspace"), `${basename(root).replace(/[^\w.-]/g, "_")}-${createHash("sha1").update(root).digest("hex").slice(0, 12)}`);
    const log = this.d.log ?? (() => undefined);
    const p = new Project(new Shadow(root, dir, git, run), new Ledger(join(dir, "changes.jsonl"), log), log, this.d.now ?? (() => new Date()));
    this.by.set(root, p);
    return p;
  }
}
