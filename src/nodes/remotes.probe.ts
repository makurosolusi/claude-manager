// Laptop-side helpers of the remotes supervisor: the tunnel probe, its latency filter and the orphaned-ssh cleanup.

/** One probe's timeout. */
export const PROBE_TIMEOUT_MS = 3_000;
/** Least latency change (ms, and share of the shown value) that is pushed; smaller moves are probe noise. */
export const LATENCY_PUSH_MS = 50;
export const LATENCY_PUSH_RATIO = 0.2;

/**
 * Probe answer: the tunnel's far end replied (with latency) or not. `listening: false` (forwards only) means the tunnel
 * itself is up but nothing answers behind it; it never fails the tunnel.
 */
export type ProbeResult = { ok: true; latencyMs: number; listening?: boolean } | { ok: false; error: string };

/** GET /favicon.ico through the tunnel: served before the dashboard's Host check, so any HTTP answer means it is reachable. */
export async function probeDashboard(port: number): Promise<ProbeResult> {
  const t = performance.now();
  try {
    await fetch(`http://127.0.0.1:${port}/favicon.ico`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).then((r) => r.body?.cancel());
    return { ok: true, latencyMs: Math.round(performance.now() - t) };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** A latency change shown to the owner: at least LATENCY_PUSH_MS and LATENCY_PUSH_RATIO of the shown value. */
export function latencyMoved(shown: number | null, fresh: number): boolean {
  if (shown === null) return true;
  const delta = Math.abs(fresh - shown);
  return delta >= LATENCY_PUSH_MS && delta >= shown * LATENCY_PUSH_RATIO;
}

/**
 * True when a `ps` command line is an ssh (argv[0] basename) forwarding laptop `localPort`. `needles` are the `-L` forms that count;
 * default the TCP form. A forward's host passes the socket form too, so ssh left by an older release (TCP form) is still recognised.
 */
export function isTunnelCommand(command: string, localPort: number, needles: readonly string[] = [` -L 127.0.0.1:${localPort}:`]): boolean {
  const argv0 = command.trim().split(/\s+/)[0] ?? "";
  return argv0.split("/").pop() === "ssh" && needles.some((n) => command.includes(n));
}

/** Seams of `killOrphanTunnel`: the process's command line (null = gone), and the signal. */
export interface OrphanOps { command(pid: number): string | null; kill(pid: number): void }
const realOrphanOps: OrphanOps = {
  command: (pid) => { const ps = Bun.spawnSync(["ps", "-o", "command=", "-p", String(pid)]); return ps.exitCode === 0 ? ps.stdout.toString() : null; },
  kill: (pid) => process.kill(pid, "SIGTERM"),
};

/** Kills `pid` only when `ps` shows it is still our tunnel ssh for `localPort` (pids get reused). */
export function killOrphanTunnel(pid: number, localPort: number, log: (line: string) => void = () => {}, ops: OrphanOps = realOrphanOps, needles?: readonly string[]): void {
  const command = ops.command(pid);
  if (command === null || !isTunnelCommand(command, localPort, needles)) return;
  try { ops.kill(pid); log(`remote tunnel: killed orphaned ssh ${pid} on port ${localPort}`); } catch (err) { log(`remote tunnel: could not kill orphaned ssh ${pid}: ${(err as Error).message}`); }
}
