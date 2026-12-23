// What a terminal is running right now, so closing it can ask first: the foreground job of the shell's PTY, read from `ps`.

/** Longest command the question shows, in characters. */
const COMMAND_MAX = 80;
const PS_ARGS = ["ps", "-axww", "-o", "pid=,pgid=,tpgid=,command="];
const PS_TIMEOUT_MS = 2_000;

/** The foreground command of the shell `pid` in a `ps -o pid=,pgid=,tpgid=,command=` listing; null when the shell itself waits at its prompt. */
export function foregroundOf(listing: string, pid: number): string | null {
  const rows = listing.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: Number(m[1]), group: Number(m[2]), front: Number(m[3]), command: m[4]!.trim() }] : [];
  });
  const shell = rows.find((r) => r.pid === pid);
  if (!shell || shell.front <= 0 || shell.front === shell.group) return null;
  const job = rows.find((r) => r.pid === shell.front) ?? rows.find((r) => r.group === shell.front);
  return job ? job.command.slice(0, COMMAND_MAX) : null;
}

/** The foreground command of the shell `pid`, or null at its prompt. "" when `ps` did not answer: something may be running. */
export async function foregroundCommand(pid: number): Promise<string | null> {
  const proc = Bun.spawn(PS_ARGS, { stdout: "pipe", stderr: "ignore", timeout: PS_TIMEOUT_MS });
  const [listing, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  if (code === 0) return foregroundOf(listing, pid);
  console.warn(`workspace: ps exited with ${code}, so what the terminal with pid ${pid} runs is unknown`);
  return "";
}
