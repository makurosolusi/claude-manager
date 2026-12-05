import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { projectRootOf } from "../host/pins.ts";
import { isClaude } from "../machine/orphans.ts";
import { listPsRows, PS_TIMEOUT_MS, type PsRow } from "../machine/process.scan.ts";
import { liveClaudes, type LiveClaude, type RegistryEntry } from "./live.claudes.ts";
import { findTranscript } from "./transcript.read.ts";

// The I/O half of live.claudes.ts: `ps`, Claude Code's pid registry, process cwds, transcript tails and settings.

/** Bytes read from a transcript's end to find its last user or assistant line. */
export const TAIL_BYTES = 256 * 1024;
const PID_FILE = /^\d+\.json$/;

const errno = (err: unknown) => (err as NodeJS.ErrnoException).code;

/** Every readable `<claudeDir>/sessions/<pid>.json`; a broken file is skipped (Claude Code rewrites it). */
export function readRegistry(dir = join(claudeDir(), "sessions")): RegistryEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (errno(err) === "ENOENT") return [];
    throw new Error(`list ${dir}: ${(err as Error).message}`, { cause: err });
  }
  const out: RegistryEntry[] = [];
  for (const n of names.filter((f) => PID_FILE.test(f))) {
    try {
      const v = JSON.parse(readFileSync(join(dir, n), "utf8"));
      if (v && typeof v === "object") out.push(v as RegistryEntry);
    } catch {
      continue; // a file mid-write or removed since the listing: the next scan reads it
    }
  }
  return out;
}

/** Time of the last user/assistant line in the transcript's last TAIL_BYTES; null when none or no file. */
export function lastActivityOf(path: string): number | null {
  let text: string;
  try {
    const fd = openSync(path, "r");
    try {
      const size = fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, TAIL_BYTES));
      const n = readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch (err) {
    if (errno(err) === "ENOENT") return null;
    throw new Error(`read transcript ${path}: ${(err as Error).message}`, { cause: err });
  }
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (!l.includes('"timestamp"') || !(l.includes('"type":"user"') || l.includes('"type":"assistant"'))) continue;
    try {
      const e = JSON.parse(l);
      const t = Date.parse(e.timestamp);
      if ((e.type === "user" || e.type === "assistant") && Number.isFinite(t)) return t;
    } catch {
      continue; // the first line of the tail is usually cut, and a line may be mid-write
    }
  }
  return null;
}

/** Claude Code's projects dir key for a cwd: every non-alphanumeric character becomes `-`. */
export const projectDirOf = (cwd: string) => join(claudeDir(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));

/** Newest `<id>.jsonl` of the cwd's projects dir written at or after `sinceMs`, skipping `taken`. */
export function newestSession(cwd: string, sinceMs: number, taken: ReadonlySet<string>): string | null {
  const dir = projectDirOf(cwd);
  let best: { id: string; mtime: number } | null = null;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if (errno(err) === "ENOENT") return null;
    throw new Error(`list ${dir}: ${(err as Error).message}`, { cause: err });
  }
  for (const n of names) {
    if (!n.endsWith(".jsonl")) continue;
    const id = n.slice(0, -".jsonl".length);
    if (taken.has(id)) continue;
    const mtime = statSync(join(dir, n), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (mtime >= sinceMs && (!best || mtime > best.mtime)) best = { id, mtime };
  }
  return best?.id ?? null;
}

/** `agent` from settings.local.json, settings.json (cwd, then its git root) and the user settings, in Claude Code's precedence. */
export function settingsAgent(cwd: string): string | null {
  const roots = [...new Set([cwd, projectRootOf(cwd)])];
  const files = [...roots.flatMap((r) => [join(r, ".claude", "settings.local.json"), join(r, ".claude", "settings.json")]), join(claudeDir(), "settings.json")];
  for (const f of files) {
    try {
      const v = JSON.parse(readFileSync(f, "utf8"))?.agent;
      if (typeof v === "string" && v) return v;
    } catch (err) {
      if (errno(err) !== "ENOENT" && errno(err) !== "ENOTDIR") console.warn(`managers: settings ${f} unreadable, its agent is ignored: ${(err as Error).message}`);
    }
  }
  return null;
}

/** Cwds of `pids` (Linux: /proc; Windows: unsupported, none; else one `lsof` run). A pid it cannot read is left out. */
export async function cwdsOf(pids: readonly number[], platform: string = process.platform): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length || platform === "win32") return out; // Windows has no lsof: the sessions are listed without a cwd
  if (platform === "linux") {
    for (const pid of pids) {
      try {
        out.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        continue; // exited since the scan, or not ours
      }
    }
    return out;
  }
  const proc = Bun.spawn(["lsof", "-a", "-d", "cwd", "-p", pids.join(","), "-Fpn"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "ignore", timeout: PS_TIMEOUT_MS });
  const text = await new Response(proc.stdout).text();
  await proc.exited; // lsof exits 1 when one pid is gone; what it printed is still right
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** Fresh scan of the live Claude Code sessions. Throws (with context) when `ps` fails, so callers fall back. */
export async function scanLiveClaudes(now = Date.now(), rows?: PsRow[]): Promise<LiveClaude[]> {
  let procs = rows;
  if (!procs) {
    const r = await listPsRows();
    if (r.error) throw new Error(r.error);
    if (!r.supported) throw new Error(`live sessions: unsupported on ${process.platform} (no process table); falling back to quiet-time rules`);
    procs = r.rows;
  }
  const registry = readRegistry();
  const known = new Set(registry.map((e) => e.pid));
  const unregistered = procs.filter((p) => !known.has(p.pid) && isClaude(p.command)).map((p) => p.pid);
  const cwds = await cwdsOf(unregistered);
  const activity = (id: string) => {
    const path = findTranscript(id);
    return path ? lastActivityOf(path) : null;
  };
  return liveClaudes({ procs, registry, now, cwdOf: (pid) => cwds.get(pid) ?? null, lastActivity: activity, newestSession, settingsAgent });
}
