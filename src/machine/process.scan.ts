import { hidden } from "./process.group.ts";
/** One row of `ps` output; `command` is truncated and never carries environment variables. */
export interface ProcInfo {
  pid: number;
  ppid: number;
  ageSec: number;
  rssKb: number;
  cpu: number;
  command: string;
}

/** A full `ps` row for classification: `command` keeps up to MAX_INTERNAL_COMMAND_CHARS and must never reach a response. */
export interface PsRow extends ProcInfo {
  uid: number;
  /** `ps` state letters; a leading `Z` is a zombie. */
  stat: string;
  /** Controlling terminal as `ps` prints it; `?` (Linux) or `??` (macOS) when there is none. */
  tty: string;
}

/** Outcome of a process listing: `supported: false` on platforms without `ps`, `error` (with context) when `ps` failed. */
export interface ScanResult {
  supported: boolean;
  procs: ProcInfo[];
  error?: string;
}

/** Like ScanResult, with full rows. */
export interface RowsResult {
  supported: boolean;
  rows: PsRow[];
  error?: string;
}

/** What one `ps` run gave back; the runner is injectable so tests never spawn. */
export interface PsOutput { code: number; out: string; err: string; signal: string | null }
export type PsRunner = (argv: string[]) => Promise<PsOutput>;

/** `ps` is killed after this long. */
export const PS_TIMEOUT_MS = 2000;
/** Commands are cut to this many characters on output (paths can be long and args can carry tokens). */
export const MAX_COMMAND_CHARS = 300;
/** Commands are kept this long internally, so a record id late in a long argv still matches. */
export const MAX_INTERNAL_COMMAND_CHARS = 4096;

const SECONDS = { minute: 60, hour: 3600, day: 86_400 } as const;
// `ps -o x=` suppresses the header and, unlike `ps -E`, never prints the environment.
const PS_COLUMNS = "pid=,ppid=,uid=,etime=,rss=,pcpu=,stat=,tty=,command=";
// pid ppid uid etime rss pcpu stat tty command
const ROW = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d.,]+)\s+(\S+)\s+(\S+)\s+(.+?)\s*$/;
// pid ppid etime rss pcpu command: the six-column layout parsePs reads.
const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d.,]+)\s+(.+?)\s*$/;

/** `ps` argv for a platform: BSD `-axo` on macOS, `-eo` on Linux. */
export const psArgv = (platform: string): string[] => ["ps", platform === "linux" ? "-eo" : "-axo", PS_COLUMNS];

/** `[[dd-]hh:]mm:ss` to seconds; null when it doesn't match that shape. */
export function parseEtime(etime: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (!m) return null;
  const [, d, h, min, s] = m;
  return Number(d ?? 0) * SECONDS.day + Number(h ?? 0) * SECONDS.hour + Number(min) * SECONDS.minute + Number(s);
}

const cut = (command: string, max: number) => (command.length > max ? `${command.slice(0, max - 1)}…` : command);
const pcpu = (s: string) => Number(s.replace(",", ".")) || 0;

/** `command` cut to MAX_COMMAND_CHARS, with an ellipsis when something was dropped. */
export const truncateCommand = (command: string): string => cut(command, MAX_COMMAND_CHARS);

/** Parses the six-column `ps` layout; lines that don't match (or have an unreadable etime) are skipped. */
export function parsePs(text: string): ProcInfo[] {
  const procs: ProcInfo[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) continue;
    const ageSec = parseEtime(m[3]!);
    if (ageSec === null) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), ageSec, rssKb: Number(m[4]), cpu: pcpu(m[5]!), command: truncateCommand(m[6]!) });
  }
  return procs;
}

/** Parses `psArgv` output; broken lines are skipped, and rows of another uid are dropped unless `uid` is null. */
export function parsePsRows(text: string, uid: number | null): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of text.split("\n")) {
    const m = ROW.exec(line);
    if (!m) continue;
    const ageSec = parseEtime(m[4]!);
    if (ageSec === null || (uid !== null && Number(m[3]) !== uid)) continue;
    rows.push({
      pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), ageSec, rssKb: Number(m[5]), cpu: pcpu(m[6]!),
      stat: m[7]!, tty: m[8]!, command: cut(m[9]!, MAX_INTERNAL_COMMAND_CHARS),
    });
  }
  return rows;
}

/** Runs `ps` with a minimal env (ps needs only PATH; nothing of ours should reach a child that lists other processes) and a timeout. */
export const spawnPs: PsRunner = async (argv) => {
  const proc = Bun.spawn(argv, { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "pipe", timeout: PS_TIMEOUT_MS, ...hidden() });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err, signal: proc.signalCode === null ? null : String(proc.signalCode) };
};

/** listPsRows options; all injectable for tests. `uid: null` keeps every user's rows. */
export interface ListRowsOpts { platform?: string; uid?: number | null; run?: PsRunner }

/** Lists this user's processes (macOS and Linux). Never throws: failures come back as `error`. */
export async function listPsRows({ platform = process.platform, uid = process.getuid?.() ?? null, run = spawnPs }: ListRowsOpts = {}): Promise<RowsResult> {
  if (platform === "win32") return { supported: false, rows: [] };
  try {
    const r = await run(psArgv(platform));
    if (r.code !== 0) {
      const why = r.signal ? `killed by ${r.signal} (timeout ${PS_TIMEOUT_MS}ms)` : `exit ${r.code}: ${r.err.trim().slice(0, MAX_COMMAND_CHARS)}`;
      return { supported: true, rows: [], error: `process scan: ps failed, ${why}` };
    }
    return { supported: true, rows: parsePsRows(r.out, uid) };
  } catch (e) {
    return { supported: true, rows: [], error: `process scan: could not run ps (${e instanceof Error ? e.message : String(e)})` };
  }
}

/** Lists this user's processes with commands truncated for output; `platform` and `run` are injectable for tests. Never throws. */
export async function listProcesses(platform: string = process.platform, run: PsRunner = spawnPs): Promise<ScanResult> {
  const r = await listPsRows({ platform, run });
  const procs = r.rows.map(({ pid, ppid, ageSec, rssKb, cpu, command }) => ({ pid, ppid, ageSec, rssKb, cpu, command: truncateCommand(command) }));
  return { supported: r.supported, procs, ...(r.error ? { error: r.error } : {}) };
}
