/** One row of `ps` output; `command` is truncated and never carries environment variables. */
export interface ProcInfo {
  pid: number;
  ppid: number;
  ageSec: number;
  rssKb: number;
  cpu: number;
  command: string;
}

/** Outcome of a process listing: `supported: false` on platforms without `ps`, `error` (with context) when `ps` failed. */
export interface ScanResult {
  supported: boolean;
  procs: ProcInfo[];
  error?: string;
}

/** `ps` is killed after this long. */
export const PS_TIMEOUT_MS = 2000;
/** Commands are cut to this many characters (paths can be long and args can carry tokens). */
export const MAX_COMMAND_CHARS = 300;

const SECONDS = { minute: 60, hour: 3600, day: 86_400 } as const;
// pid ppid etime rss pcpu command; `ps -o x=` suppresses the header and, unlike `ps -E`, never prints the environment.
const PS_ARGS = ["ps", "-axo", "pid=,ppid=,etime=,rss=,pcpu=,command="];
const LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+([\d.,]+)\s+(.+?)\s*$/;

/** `[[dd-]hh:]mm:ss` to seconds; null when it doesn't match that shape. */
export function parseEtime(etime: string): number | null {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime);
  if (!m) return null;
  const [, d, h, min, s] = m;
  return Number(d ?? 0) * SECONDS.day + Number(h ?? 0) * SECONDS.hour + Number(min) * SECONDS.minute + Number(s);
}

/** `command` cut to MAX_COMMAND_CHARS, with an ellipsis when something was dropped. */
export const truncateCommand = (command: string): string =>
  command.length > MAX_COMMAND_CHARS ? `${command.slice(0, MAX_COMMAND_CHARS - 1)}…` : command;

/** Parses `ps` output; lines that don't match (or have an unreadable etime) are skipped. */
export function parsePs(text: string): ProcInfo[] {
  const procs: ProcInfo[] = [];
  for (const line of text.split("\n")) {
    const m = LINE.exec(line);
    if (!m) continue;
    const ageSec = parseEtime(m[3]!);
    if (ageSec === null) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), ageSec, rssKb: Number(m[4]), cpu: Number(m[5]!.replace(",", ".")) || 0, command: truncateCommand(m[6]!) });
  }
  return procs;
}

/** Lists processes with `ps` (macOS and Linux); `platform` is injectable for tests. Never throws: failures come back as `error`. */
export async function listProcesses(platform: string = process.platform): Promise<ScanResult> {
  if (platform === "win32") return { supported: false, procs: [] };
  try {
    // A minimal env: ps needs only PATH, and nothing of ours should reach a child that lists other processes.
    const proc = Bun.spawn(PS_ARGS, { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" }, stdout: "pipe", stderr: "pipe", timeout: PS_TIMEOUT_MS });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    if (code !== 0) {
      const why = proc.signalCode ? `killed by ${proc.signalCode} (timeout ${PS_TIMEOUT_MS}ms)` : `exit ${code}: ${err.trim().slice(0, MAX_COMMAND_CHARS)}`;
      return { supported: true, procs: [], error: `process scan: ps failed, ${why}` };
    }
    return { supported: true, procs: parsePs(out) };
  } catch (e) {
    return { supported: true, procs: [], error: `process scan: could not run ps (${e instanceof Error ? e.message : String(e)})` };
  }
}
