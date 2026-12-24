import { Database } from "bun:sqlite";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gitRoot } from "../claude/claude.paths.ts";
import { knownFolders } from "../claude/claude.projects.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { isHidden } from "../projects/projects.hidden.ts";
import { isBusy, remove } from "../search/search.index.ts";
import { pathEnv } from "../server/project.env.ts";
import { describeProject } from "../server/project.path.ts";
import { cutDoc, holdsKey, listDocs, looksPrivate, statDoc } from "./memory.docs.ts";
import { MemoryIndex, memoryDbPath } from "./memory.index.ts";
import { openTaskReader, taskHash, taskPieces, taskProjects, taskRef, tasksAfter, tasksPath } from "./memory.tasks.ts";
import type { KnownFile, Piece } from "./memory.types.ts";

// Keeps memory.db filled from the dashboard's own thread, in steps so short that no page waits (as search.reader.ts).

/** A step stops starting new work after this long. */
const STEP_MS = 6;
/** Rest between two steps, for the pages. */
const REST_MS = 5;
/** Quiet time between two passes. */
export const PASS_INTERVAL_MS = 30_000;
const PROJECT_FILES_MAX = 2000;
const PIECES_MAX = 50_000;
const TASK_BATCH = 100;

export interface MemoryOptions {
  /** The folders of every known project. */
  folders: () => readonly string[];
  hidden?: () => readonly string[];
  path?: string;
  tasks?: string;
  log?: (line: string) => void;
  piecesMax?: number;
}

export interface PassStats { projects: number; files: number; read: number; pieces: number; steps: number; /** The longest the thread was held at once, in ms. */ longestMs: number; busy: boolean }

interface Project { key: string; root: string; documents: boolean }
interface Candidate { project: Project; realRoot: string; file: Omit<KnownFile, "hash">; known?: KnownFile }

/** What the index holds: its projects, each document's piece count and each task's hash. */
interface Held { projects: Set<string>; files: Map<string, number>; tasks: Map<string, string> }

const STOPPED = Symbol("stopped");
const isCorrupt = (err: Error) => /SQLITE_(CORRUPT|NOTADB)|malformed|not a database/i.test(`${(err as { code?: string }).code} ${err.message}`);
const rest = () => new Promise<void>((done) => setTimeout(done, REST_MS));
const fold = process.platform === "darwin" || process.platform === "win32" ? (s: string) => s.toLowerCase() : (s: string) => s;
const idOf = (project: string, ref: string) => `${project}\0${ref}`;

function held(path: string): Held {
  const db = new Database(path, { readwrite: true });
  try {
    db.run("PRAGMA query_only = ON");
    const out: Held = { projects: new Set(), files: new Map(), tasks: new Map() };
    for (const r of db.query<{ project: string }, []>("SELECT project FROM items UNION SELECT project FROM files").all()) out.projects.add(r.project);
    const rows = db.query<{ project: string; source: string; ref: string; n: number; hash: string }, []>(
      "SELECT project, source, ref, count(*) AS n, min(hash) AS hash FROM items GROUP BY project, source, ref",
    ).all();
    for (const r of rows) {
      if (r.source === "task") out.tasks.set(idOf(r.project, r.ref), `${r.hash}:${r.n}`);
      else out.files.set(idOf(r.project, r.ref), r.n);
    }
    return out;
  } finally {
    db.close();
  }
}

export class MemoryService {
  private ix: MemoryIndex | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private done = false;
  private from = 0;
  private stats!: PassStats;
  private readonly logged = new Set<string>();
  /** Documents the cap leaves out, so they are not read again while there is no room. */
  private readonly over = new Map<string, { mtime: number; size: number; pieces: number }>();

  constructor(private readonly opts: MemoryOptions) {}

  /** Whether everything has been read once; until then a search says it is still reading. */
  status(): { done: boolean } {
    return { done: this.done };
  }

  start(): void {
    const again = async () => {
      try {
        await this.pass();
      } catch (err) {
        this.fail("pass", err as Error);
      }
      if (!this.stopped) this.timer = setTimeout(() => void again(), PASS_INTERVAL_MS);
    };
    void again();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.ix?.close();
    this.ix = null;
  }

  /** The index during a pass; `stop` closes it at any await, and the pass then ends here. */
  private get open(): MemoryIndex {
    if (!this.ix) throw STOPPED;
    return this.ix;
  }

  private fail(what: string, err: Error): void {
    const line = `memory: ${what}: ${err.message}`;
    if (this.logged.has(line)) return;
    this.logged.add(line);
    (this.opts.log ?? ((l: string) => console.warn(l)))(line);
  }

  /** Ends a step once it has run STEP_MS (or `now`); after `stop` nothing goes on. */
  private async breathe(now = false): Promise<void> {
    const ms = performance.now() - this.from;
    if (now || ms >= STEP_MS) {
      this.stats.steps++;
      this.stats.longestMs = Math.max(this.stats.longestMs, ms);
      await rest();
      this.from = performance.now();
    }
    if (this.stopped) throw STOPPED;
  }

  private wrote(ok: boolean): void {
    if (!ok) this.stats.busy = true;
  }

  async pass(): Promise<PassStats> {
    this.stats = { projects: 0, files: 0, read: 0, pieces: 0, steps: 0, longestMs: 0, busy: false };
    if (this.stopped) return this.stats;
    this.from = performance.now();
    const path = this.opts.path ?? memoryDbPath();
    try {
      this.ix ??= MemoryIndex.open(path, this.opts.log);
      if (!this.ix) return { ...this.stats, busy: true };
      const index = held(path);
      const hidden = (this.opts.hidden ?? (() => loadConfigSync().hiddenProjects ?? []))().map(fold);
      const shown = (folder: string) => !isHidden(fold(folder), hidden);
      const projects = await this.projects(shown);
      this.stats.projects = projects.size;
      for (const key of index.projects) {
        if (projects.has(key)) continue;
        this.wrote(this.open.removeProject(key));
        await this.breathe();
      }
      const used = await this.tasks(projects, index, shown);
      await this.documents(projects, index, shown, used);
      this.stats.pieces = this.open.count();
      await this.breathe(true);
      if (!this.stats.busy) this.done = true;
    } catch (err) {
      if (err === STOPPED) return this.stats;
      if (isBusy(err)) return { ...this.stats, busy: true };
      if (isCorrupt(err as Error)) {
        this.ix?.close();
        this.ix = null;
        remove(path); // only a cache: the next pass builds it again
      }
      throw err;
    }
    return this.stats;
  }

  private async projects(shown: (folder: string) => boolean): Promise<Map<string, Project>> {
    const out = new Map<string, Project>();
    const env = { ...pathEnv(), home: process.env.HOME || homedir() };
    for (const cwd of this.opts.folders()) {
      try {
        const root = gitRoot(cwd);
        if (!existsSync(cwd) || !shown(cwd) || !shown(root)) continue;
        const key = root.replace(/[^a-zA-Z0-9]/g, "-");
        // A linked worktree holds a copy of its project's documents: only its tasks are its own.
        if (!out.has(key)) out.set(key, { key, root, documents: describeProject(root, env).kind !== "worktree" });
      } catch (err) {
        this.fail(`project ${cwd}`, err as Error);
      }
      await this.breathe();
    }
    return out;
  }

  /** One project's work: its failure is logged once and the others go on. */
  private async each(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      if (err === STOPPED || isBusy(err) || isCorrupt(err as Error)) throw err;
      this.fail(what, err as Error);
    }
  }

  /** Brings the tasks up to date; returns how many pieces they take. */
  private async tasks(projects: Map<string, Project>, index: Held, shown: (folder: string) => boolean): Promise<number> {
    let used = 0;
    const path = this.opts.tasks ?? tasksPath();
    let db: Database | null = null;
    await this.each(`tasks ${path}`, async () => {
      db = openTaskReader(path);
      if (!db) return;
      const stored = taskProjects(db);
      for (const { key } of projects.values()) {
        await this.each(`tasks of ${key}`, async () => {
          const seen = new Set<string>();
          for (const name of stored.filter((s) => fold(s) === fold(key))) {
            for (let after = 0; ; ) {
              const rows = tasksAfter(db!, name, after, TASK_BATCH);
              if (!rows.length) break;
              after = rows.at(-1)!.id;
              for (const row of rows) {
                if (!shown(row.cwd)) continue;
                const ref = taskRef(row);
                const had = index.tasks.get(idOf(key, ref));
                if (had?.startsWith(`${taskHash(row)}:`)) {
                  seen.add(ref);
                  used += Number(had.split(":")[1]);
                } else {
                  const pieces = taskPieces(row);
                  if (pieces.length) {
                    seen.add(ref);
                    used += pieces.length;
                    this.wrote(this.open.replaceTask(key, ref, pieces));
                  }
                }
                await this.breathe();
              }
              await this.breathe();
            }
          }
          for (const ref of this.open.taskRefs(key)) {
            if (seen.has(ref)) continue;
            this.wrote(this.open.replaceTask(key, ref, []));
            await this.breathe();
          }
        });
      }
    });
    (db as Database | null)?.close();
    return used;
  }

  private async documents(projects: Map<string, Project>, index: Held, shown: (folder: string) => boolean, used: number): Promise<void> {
    const found: Candidate[] = [];
    for (const project of projects.values()) {
      await this.each(`documents of ${project.root}`, async () => {
        const known = new Map(this.open.files(project.key).map((f) => [f.path, f]));
        const listed = project.documents ? await listDocs(project.root) : [];
        await this.breathe();
        if (!listed) {
          for (const path of known.keys()) used += index.files.get(idOf(project.key, path)) ?? 0;
          return;
        }
        const realRoot = realpathSync(project.root);
        const mine: Candidate[] = [];
        for (const path of listed) {
          await this.each(`document ${join(project.root, path)}`, async () => {
            const st = shown(join(project.root, path)) ? statDoc(realRoot, path) : null;
            if (st) mine.push({ project, realRoot, file: { project: project.key, path, ...st }, known: known.get(path) });
          });
          await this.breathe();
        }
        const kept = mine.sort((a, b) => b.file.mtime - a.file.mtime).slice(0, PROJECT_FILES_MAX);
        for (const c of kept) found.push(c);
        const paths = new Set(kept.map((c) => c.file.path));
        for (const path of known.keys()) {
          if (paths.has(path)) continue;
          this.wrote(this.open.forgetFile(project.key, path));
          await this.breathe();
        }
      });
    }
    this.stats.files = found.length;
    const max = this.opts.piecesMax ?? PIECES_MAX;
    for (const c of found.sort((a, b) => b.file.mtime - a.file.mtime)) {
      await this.each(`document ${join(c.project.root, c.file.path)}`, async () => {
        used += await this.document(c, index, max - used);
      });
      await this.breathe();
    }
  }

  /** Reads one document if it changed; returns the pieces it takes of the `room` left. */
  private async document(c: Candidate, index: Held, room: number): Promise<number> {
    const { file, known } = c;
    const id = idOf(file.project, file.path);
    const same = (a: { mtime: number; size: number }) => a.mtime === file.mtime && a.size === file.size;
    const out = this.over.get(id);
    let count = known && same(known) ? (index.files.get(id) ?? 0) : out && same(out) && out.pieces > room ? out.pieces : null;
    let write: { hash: string; pieces: Piece[] } | null = null;
    if (count === null) {
      const text = await Bun.file(join(c.realRoot, file.path)).text();
      if (this.stopped) throw STOPPED;
      this.stats.read++;
      const hash = Bun.hash(text).toString(16);
      const pieces: Piece[] = [];
      for (const cut of holdsKey(text) ? [] : cutDoc(file.path, text)) {
        if (!looksPrivate(`${cut.title}\n${cut.text}`)) pieces.push({ ...cut, at: file.mtime, cwd: c.project.root, state: null, hash });
        await this.breathe();
      }
      count = pieces.length;
      write = { hash, pieces };
    }
    if (count > room) {
      this.over.set(id, { mtime: file.mtime, size: file.size, pieces: count });
      if (known) this.wrote(this.open.forgetFile(file.project, file.path));
      return 0;
    }
    this.over.delete(id);
    if (write) {
      await this.breathe(true); // one transaction can't be cut: it gets a step of its own
      this.wrote(this.open.replaceFile({ ...file, hash: write.hash }, write.pieces));
    }
    return count;
  }
}

let running: MemoryService | null = null;

/** Starts reading documents and tasks in the background; returns the way to stop. A read-only dashboard writes nothing. */
export function startMemory(db: Database, readOnly: boolean): () => void {
  if (readOnly) return () => undefined;
  const service = new MemoryService({ folders: () => knownFolders(db) });
  running = service;
  service.start();
  return () => {
    service.stop();
    if (running === service) running = null;
  };
}

/** Null while this process reads nothing. */
export const memoryStatus = (): { done: boolean } | null => running?.status() ?? null;
