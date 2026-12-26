import { readFileSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir, claudeDir, pluginsRoot } from "../app.paths.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import type { CleanupId, ProjectUsage, UsageRow, UsageView } from "../server/machine.types.ts";
import { listEntries } from "./cleanup.catalog.ts";
import { reclaimFigures } from "./cleanup.service.ts";
import { DEFAULT_WALK_CAPS, displayPath, maskHome, walkSize, type WalkResult } from "./disk.walk.ts";

/** Biggest projects listed in the "By project" table. */
export const MAX_PROJECTS = 50;
/** A scan that outlives the walk budget by this much (a hung syscall) is given up on. */
const WATCHDOG_MARGIN_MS = 10_000;
/** A look at numbers older than this starts a rescan. */
export const STALE_MS = 6 * 3_600_000;
/** After a failed scan a look starts no new one for this long. */
export const RETRY_MS = 10 * 60_000;
const USAGE_FILE_MODE = 0o600;
const USAGE_DIR_MODE = 0o700;
const HINT_NOTE = "bun pm cache rm · npm cache clean --force";
/** Where the last scan is kept so a restart still shows it. */
const usageFile = () => join(appDir(), "machine", "usage.json");

type Group = UsageRow["group"];
/** One scan's rows; swappable in tests via `usageJob.reset`. */
export interface Scan { rows: UsageRow[]; projects: ProjectUsage[]; partialReason: string | null }

const isoOrNull = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const emptyView = (status: UsageView["status"]): UsageView => ({ status, scannedAt: null, tookMs: null, rows: [], projects: [], totalBytes: 0, error: null, partialReason: null });

async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    // A missing area is zero bytes; an unreadable one is flagged partial by its own walk.
    return [];
  }
}

/** `plugins/cache/<m>/<p>/<v>` dirs carrying an `.orphaned_at` marker. */
async function findOrphanVersions(cache: string): Promise<string[]> {
  const found: string[] = [];
  for (const m of await names(cache))
    for (const p of await names(join(cache, m)))
      for (const v of await names(join(cache, m, p))) {
        const dir = join(cache, m, p, v);
        if (await Bun.file(join(dir, ".orphaned_at")).exists()) found.push(dir);
      }
  return found;
}

/** The known projects, as the preview gets them; without them no clean-up figure is worked out. */
type Projects = () => ClaudeProject[] | Promise<ClaudeProject[]>;

/** Fills what each row's clean-up would move now; a row stays null when that can't be told. */
async function addReclaim(rows: UsageRow[], projects: Projects, budgetMs: number, signal?: AbortSignal): Promise<void> {
  try {
    const figures = await reclaimFigures(rows.flatMap((r) => (r.cleanup ? [r.cleanup] : [])), { projects, budgetMs }, signal);
    for (const r of rows) {
      const f = r.cleanup ? figures.get(r.cleanup) : undefined;
      if (f) { r.reclaimBytes = f.bytes; r.reclaimCount = f.count; }
    }
  } catch (err) {
    signal?.throwIfAborted();
    console.warn(`machine: usage scan: clean-up sizes not known: ${maskHome((err as Error).message)}`);
  }
}

/** One scan: walks every fixed root in turn (gentle on the disk) under a shared 60 s budget; `signal` ends it early. */
async function scan(signal?: AbortSignal, known?: Projects): Promise<Scan> {
  const deadline = performance.now() + DEFAULT_WALK_CAPS.maxMs;
  const reasons: string[] = [];
  const walk = async (path: string): Promise<WalkResult> => {
    signal?.throwIfAborted(); // between walks; walkSize itself checks the signal per entry
    const r = await walkSize(path, { ...DEFAULT_WALK_CAPS, maxMs: Math.max(1, deadline - performance.now()) }, signal);
    if (r.reason) reasons.push(`${displayPath(path)}: ${r.reason}`);
    return r;
  };
  const rows: UsageRow[] = [];
  const area = async (id: string, group: Group, label: string, paths: string[], display: string, cleanup: CleanupId | null, note: string | null = null): Promise<number> => {
    let bytes = 0, files = 0, partial = false;
    for (const p of paths) {
      const r = await walk(p);
      bytes += r.bytes; files += r.files; partial ||= r.partial;
    }
    rows.push({ id, group, label, path_display: display, bytes, files, partial, cleanup, note, reclaimBytes: null, reclaimCount: null });
    return bytes;
  };
  const c = claudeDir();
  const cd = (...parts: string[]) => join(c, ...parts);
  const shown = (id: string, label: string, ...rel: string[]) => area(id, "claude", label, rel.map((r) => cd(r)), displayPath(cd(rel[0]!)), null);

  // Transcripts: one walk per project, which also gives the "By project" table.
  const projects: ProjectUsage[] = [];
  let tBytes = 0, tFiles = 0, tPartial = false;
  const projectsDir = cd("projects");
  for (const slug of await names(projectsDir)) {
    const dir = join(projectsDir, slug);
    const r = await walk(dir);
    tBytes += r.bytes; tFiles += r.files; tPartial ||= r.partial;
    const sessions = (await names(dir)).filter((n) => n.endsWith(".jsonl")).length;
    projects.push({ slug, path_display: displayPath(dir), bytes: r.bytes, sessions, oldestAt: isoOrNull(r.oldestMtimeMs), newestAt: isoOrNull(r.newestMtimeMs) });
  }
  rows.push({ id: "transcripts", group: "claude", label: "Transcripts", path_display: displayPath(projectsDir), bytes: tBytes, files: tFiles, partial: tPartial, cleanup: "transcripts", note: "Memory folders are never cleaned", reclaimBytes: null, reclaimCount: null });
  projects.sort((a, b) => b.bytes - a.bytes);

  await area("file-history", "claude", "File history", [cd("file-history")], displayPath(cd("file-history")), "file-history");
  await area("shell-snapshots", "claude", "Shell snapshots", [cd("shell-snapshots")], displayPath(cd("shell-snapshots")), "shell-snapshots");
  await area("debug-logs", "claude", "Debug logs", [cd("debug")], displayPath(cd("debug")), "debug-logs");
  await area("legacy-dirs", "claude", "Legacy folders", ["todos", "statsig", "logs", "image-cache"].map((d) => cd(d)), `${displayPath(c)}/{todos,statsig,logs,image-cache}`, "legacy-dirs", "No longer written by Claude Code");
  await area("plans", "claude", "Plans", [cd("plans")], displayPath(cd("plans")), "plans");
  await area("paste-cache", "claude", "Paste cache", [cd("paste-cache")], displayPath(cd("paste-cache")), "paste-cache");
  await area("session-env", "claude", "Session metadata", [cd("session-env")], displayPath(cd("session-env")), "session-env");

  const plugins = pluginsRoot();
  const orphans = await findOrphanVersions(join(plugins, "cache"));
  const orphanBytes = await area("plugin-orphans", "claude", "Superseded plugin versions", orphans, `${displayPath(join(plugins, "cache"))} (orphaned)`, "plugin-orphans", `${orphans.length} old version(s)`);
  const pluginsRow = rows.length;
  await area("plugins", "claude", "Plugins (kept)", [plugins], displayPath(plugins), null);
  rows[pluginsRow]!.bytes = Math.max(0, rows[pluginsRow]!.bytes - orphanBytes);

  await shown("history", "History", "history.jsonl");
  await shown("stats-cache", "Stats cache", "stats-cache.json");
  await shown("backups", "Claude Code backups", "backups");
  await shown("usage-data", "Usage data", "usage-data");
  await shown("tasks", "Tasks", "tasks");
  await shown("uploads", "Uploads", "uploads");
  await area("feedback", "claude", "Feedback", (await names(c)).filter((n) => n.startsWith("feedback")).map((n) => cd(n)), `${displayPath(c)}/feedback*`, null);

  const a = appDir();
  const ad = (...parts: string[]) => join(a, ...parts);
  await area("vault", "claude-manager", "Session vault", [ad("host", "vault")], displayPath(ad("host", "vault")), "vault-forgotten", "Only copies of sessions no longer tracked are offered");
  await area("cm-leftovers", "claude-manager", "Crashed writes and corrupt state", (await listEntries("cm-leftovers")).map((rel) => ad(rel)), displayPath(a), "cm-leftovers");
  await area("cm-backups", "claude-manager", "Config backups", [ad("backups")], displayPath(ad("backups")), null, "Needed to revert applied config");
  await area("cm-db", "claude-manager", "Database", (await names(a)).filter((n) => n.startsWith("data.db")).map((n) => ad(n)), `${displayPath(a)}/data.db*`, null);
  await area("cm-brain", "claude-manager", "Brain", [ad("brain")], displayPath(ad("brain")), null);

  const uid = process.getuid?.();
  const claudeTmp = join(tmpdir(), `claude-${uid ?? ""}`);
  await area("claude-temp", "temp", "Claude temp folder", uid === undefined ? [] : [claudeTmp], displayPath(claudeTmp), null, "Shown only");
  rows.push({ id: "hint-caches", group: "temp", label: "Other caches", path_display: "", bytes: 0, files: 0, partial: false, cleanup: null, note: HINT_NOTE, reclaimBytes: null, reclaimCount: null });
  if (known) await addReclaim(rows, known,Math.max(0, deadline - performance.now()), signal);
  return { rows, projects: projects.slice(0, MAX_PROJECTS), partialReason: reasons.length ? reasons.slice(0, 3).join("; ") : null };
}

let cache: UsageView | null = null;
let loaded = false;
let running: Promise<void> | null = null;
let generation = 0;
let rescan = false;
let scanner: (signal: AbortSignal, projects?: Projects) => Promise<Scan> = scan;
/** The project list the latest caller gave; the scans use it. */
let projectList: Projects | undefined;
let failedAt = 0;
let watchdogMs = DEFAULT_WALK_CAPS.maxMs + WATCHDOG_MARGIN_MS;
/** A scan the watchdog gave up on, until it has really ended; the next scan waits for it, so two walks never overlap. */
let abandoned: Promise<unknown> | null = null;

/** Last scan from disk; null when absent or unreadable (the job then rescans). */
function loadFromDisk(): UsageView | null {
  try {
    const v = JSON.parse(readFileSync(usageFile(), "utf8")) as UsageView;
    if (!v || !Array.isArray(v.rows) || !Array.isArray(v.projects)) return null;
    // A file saved by an older version has no clean-up figures.
    return { ...v, status: "idle", rows: v.rows.map((r) => ({ ...r, reclaimBytes: r.reclaimBytes ?? null, reclaimCount: r.reclaimCount ?? null })) };
  } catch {
    // Missing or corrupt cache file: treated as a cold start.
    return null;
  }
}

async function persist(v: UsageView): Promise<void> {
  const file = usageFile();
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await mkdir(join(appDir(), "machine"), { recursive: true, mode: USAGE_DIR_MODE });
    await writeFile(tmp, JSON.stringify(v), { mode: USAGE_FILE_MODE });
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    console.warn(`machine: could not save the usage scan (${(e as NodeJS.ErrnoException).code ?? "error"})`);
  }
}

/** Rejects after `ms` and aborts `ctrl`, so a hung syscall can't hold `running` forever and the walk stops; `clear` stops the timer. */
function watchdog(ms: number, ctrl: AbortController): { timeout: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`gave up after ${ms} ms`);
      ctrl.abort(err);
      reject(err);
    }, ms);
  });
  return { timeout, clear: () => clearTimeout(timer) };
}

function begin(): void {
  const gen = generation;
  const started = Date.now();
  const ctrl = new AbortController();
  const dog = watchdog(watchdogMs, ctrl);
  // Waits for an abandoned walk first (the watchdog covers that wait too): a hung disk fails scans, never stacks them.
  const work = (abandoned ?? Promise.resolve()).then(() => scanner(ctrl.signal, projectList));
  running = (async () => {
    let next: UsageView;
    try {
      const s = await Promise.race([work, dog.timeout]);
      next = { status: "idle", scannedAt: new Date().toISOString(), tookMs: Date.now() - started, rows: s.rows, projects: s.projects, totalBytes: s.rows.reduce((n, r) => n + r.bytes, 0), error: null, partialReason: s.partialReason };
    } catch (e) {
      next = { ...(cache ?? emptyView("error")), status: "error", error: maskHome(`usage scan failed: ${(e as Error).message}`) };
      if (ctrl.signal.aborted) {
        // Its outcome was already reported above; this only marks when the walk has really stopped.
        const ended: Promise<unknown> = work.then(
          () => { if (abandoned === ended) abandoned = null; },
          () => { if (abandoned === ended) abandoned = null; },
        );
        abandoned = ended;
      }
    } finally {
      dog.clear();
    }
    if (gen !== generation) return; // reset() ran meanwhile; this result belongs to an old world.
    cache = next;
    running = null;
    failedAt = next.status === "error" ? Date.now() : 0;
    if (next.status === "idle") await persist(next);
    if (rescan) { rescan = false; begin(); } // something changed on disk during the scan; its numbers are stale
  })();
}

/** Disk-use scan with one scan at a time; reads answer from the last result and never wait on a walk. */
export const usageJob = {
  /** Last result (loaded from disk on a cold start); a cold cache or one older than STALE_MS starts a scan and answers `scanning`. */
  view(projects?: Projects): UsageView {
    projectList = projects ?? projectList;
    if (!loaded) { loaded = true; cache = loadFromDisk(); }
    const stale = !cache?.scannedAt || Date.now() - Date.parse(cache.scannedAt) > STALE_MS;
    if (stale && !running && Date.now() - failedAt >= RETRY_MS) begin();
    return running ? { ...(cache ?? emptyView("scanning")), status: "scanning" } : cache ?? emptyView("scanning");
  },
  /** Starts a rescan; one already running is followed by another, since its numbers predate this call. Returns the view. */
  start(projects?: Projects): UsageView {
    projectList = projects ?? projectList;
    if (!loaded) { loaded = true; cache = loadFromDisk(); }
    if (running) rescan = true;
    else begin();
    return usageJob.view();
  },
  /** Forgets all state; tests may swap the scan and the watchdog limit. */
  reset(o: { scan?: (signal: AbortSignal, projects?: Projects) => Promise<Scan>; watchdogMs?: number } = {}): void {
    generation++; cache = null; loaded = false; running = null; rescan = false; abandoned = null; projectList = undefined; failedAt = 0;
    scanner = o.scan ?? scan;
    watchdogMs = o.watchdogMs ?? DEFAULT_WALK_CAPS.maxMs + WATCHDOG_MARGIN_MS;
  },
  /** Resolves when the running scan ends (tests only). */
  async idle(): Promise<void> { while (running) await running; },
};
