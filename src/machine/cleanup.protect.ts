import { hidden } from "./process.group.ts";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { readSources } from "../claude/settings.read.ts";
import { readOwned } from "../host/host.owned.ts";
import { loadState } from "../host/host.state.ts";
import { managedSettingsPaths } from "../policy/policy.managed.ts";
import type { ClaudeProject } from "../server/claude.types.ts";
import { displayPath } from "./disk.walk.ts";
import { isClaude } from "./orphans.ts";
import { winProcs } from "./process.list.win.ts";
import { parseEtime } from "./process.scan.ts";

// Retention R and the protected session set (PLAN/18 §7.1); recomputed at preview and again at run.

/** Claude Code's default `cleanupPeriodDays`, also the floor of R when no managed value is set. */
export const DEFAULT_RETENTION_DAYS = 30;
const PS_TIMEOUT_MS = 2000;
export const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A running `claude` process: its argv (never shown or logged) and start time. */
export interface LiveClaude { argv: string; startMs: number }

/** What the tests (and the server) inject. */
export interface ProtectDeps {
  projects?: () => ClaudeProject[] | Promise<ClaudeProject[]>;
  managed?: () => string[];
  liveClaude?: () => Promise<LiveClaude[]>;
  now?: () => number;
}

/** R, or why it can't be told. `days` is still a usable N default when blocked. */
export interface Retention { days: number; managed: boolean; blocked: string | null }

const validDays = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1;

/** R: a managed `cleanupPeriodDays` wins; else the max of user, every known project's project and local files, and 30. */
export async function retention(projects: ClaudeProject[], managed: () => string[] = managedSettingsPaths): Promise<Retention> {
  const lists = await Promise.all([readSources(null, { managed }), ...projects.map((p) => readSources(p.cwd, { managed }))]);
  const byPath = new Map(lists.flat().map((s) => [s.file.path, s]));
  const all = [...byPath.values()];
  let managedDays: number | undefined;
  for (const s of all) if (s.file.scope === "managed" && validDays(s.parsed?.cleanupPeriodDays)) managedDays = s.parsed.cleanupPeriodDays;
  if (managedDays !== undefined) return { days: managedDays, managed: true, blocked: null };
  const broken = all.find((s) => s.source.error !== null);
  let days = DEFAULT_RETENTION_DAYS;
  for (const s of all) if (validDays(s.parsed?.cleanupPeriodDays)) days = Math.max(days, s.parsed.cleanupPeriodDays);
  const blocked = broken ? `Can't tell Claude Code's retention period: ${displayPath(broken.file.path)} doesn't parse. Fix it first.` : null;
  return { days, managed: false, blocked };
}

/** Session ids that must not be touched; `all` (with `why`) when one source can't be read: fail closed. */
export interface Protected { ids: Set<string>; all: boolean; why: string | null; oldestClaudeStartMs: number | null }

/** Ids named in `claude/sessions/*`: a UUID file name, a `sessionId` field, or (unparseable) any UUID in the text. */
async function sessionFileIds(ids: Set<string>): Promise<void> {
  const dir = join(claudeDir(), "sessions");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`read ${displayPath(dir)}: ${msg(err)}`, { cause: err });
  }
  for (const name of names) {
    for (const id of name.match(UUID_RE) ?? []) ids.add(id.toLowerCase());
    const text = await Bun.file(join(dir, name)).text().catch((err: unknown) => {
      throw new Error(`read ${displayPath(join(dir, name))}: ${msg(err)}`, { cause: err });
    });
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null; // tolerant on purpose: a half-written file still names its session in the text (UUID scan below)
    }
    const field = (parsed as { sessionId?: unknown } | null)?.sessionId;
    if (typeof field === "string") ids.add(field.toLowerCase());
    for (const id of text.match(UUID_RE) ?? []) ids.add(id.toLowerCase());
  }
}

/** state.json record ids, owned.json ids, `claude/sessions/*` ids and UUIDs in live `claude` argv. */
export async function protectedSessions(liveClaude: () => Promise<LiveClaude[]> = psClaude): Promise<Protected> {
  const ids = new Set<string>();
  try {
    for (const m of loadState().managers) ids.add(String(m.id).toLowerCase());
    for (const id of Object.keys(readOwned())) ids.add(id.toLowerCase());
    await sessionFileIds(ids);
    const live = await liveClaude();
    for (const p of live) for (const id of p.argv.match(UUID_RE) ?? []) ids.add(id.toLowerCase());
    const oldest = live.length ? Math.min(...live.map((p) => p.startMs)) : null;
    return { ids, all: false, why: null, oldestClaudeStartMs: oldest };
  } catch (err) {
    return { ids, all: true, why: `protecting everything: ${msg(err)}`, oldestClaudeStartMs: null };
  }
}

/** Claude Code processes in `ps -o etime=,command=` output. Throws on output with no rows: `ps` always lists itself. */
export function parseLiveClaude(out: string, now: number): LiveClaude[] {
  if (!out.trim()) throw new Error("ps printed nothing; can't tell which sessions run");
  const live: LiveClaude[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\S+)\s+(.+)$/.exec(line);
    const age = m ? parseEtime(m[1]!) : null;
    if (m && age !== null && isClaude(m[2]!)) live.push({ argv: m[2]!, startMs: now - age * 1000 });
  }
  return live;
}

/**
 * Running Claude Code processes from `ps` (own minimal env, 2 s timeout; Win32_Process on Windows). Throws on any
 * failure, so the caller fails closed; an empty list is trusted only from a listing that succeeded.
 */
export async function psClaude(now = Date.now()): Promise<LiveClaude[]> {
  // Windows has no `ps`: Win32_Process, freshly listed (throws on failure, so the caller still fails closed). A claude
  // whose start Windows did not report counts as started at 0, the oldest, so it protects the most.
  if (process.platform === "win32") return winProcs({ fresh: true }).flatMap((p) => (isClaude(p.command) ? [{ argv: p.command, startMs: p.createdMs ?? 0 }] : []));
  const flag = process.platform === "linux" ? "-eo" : "-axo";
  const proc = Bun.spawn(["ps", flag, "etime=,command="], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "pipe", timeout: PS_TIMEOUT_MS, ...hidden() });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code !== 0 || proc.signalCode) throw new Error(`ps exited ${code}${proc.signalCode ? ` (${proc.signalCode})` : ""}; can't tell which sessions run`);
  return parseLiveClaude(out, now);
}
