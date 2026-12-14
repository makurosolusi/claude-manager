import { connect } from "node:net";
import { PROBE_TIMEOUT_MS, type ProbeResult } from "./remotes.probe.ts";

// Probe of a custom port forward. The far end is the user's own app, so nothing is sent: a server that waits for the client keeps the
// socket open (listening); ssh closes the channel at once when the remote refuses the connection (not listening).

/** A socket still open after this long, or one that got data, means something listens behind the tunnel. */
export const LISTEN_HOLD_MS = 800;

/** Options of `probeForward`; tests shorten the hold. */
export interface ForwardProbeOpts { holdMs?: number; timeoutMs?: number }

/**
 * Connects to 127.0.0.1:port and reads the three outcomes: refused locally = the tunnel is down (not ok); data, or still open after
 * `holdMs` = listening; closed sooner without data = not listening. A round trip slower than `holdMs` reads as listening.
 */
export function probeForward(port: number, o: ForwardProbeOpts = {}): Promise<ProbeResult> {
  const holdMs = o.holdMs ?? LISTEN_HOLD_MS;
  const t0 = performance.now();
  return new Promise((resolve) => {
    const sock = connect({ host: "127.0.0.1", port });
    let connectedAt: number | null = null;
    let done = false;
    const finish = (r: ProbeResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(hold);
      sock.destroy();
      resolve(r);
    };
    const answer = (listening: boolean) => finish({ ok: true, latencyMs: Math.round((connectedAt ?? performance.now()) - t0), listening });
    let hold: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => finish({ ok: false, error: `no answer from 127.0.0.1:${port} in ${(o.timeoutMs ?? PROBE_TIMEOUT_MS) / 1000}s` }), o.timeoutMs ?? PROBE_TIMEOUT_MS);
    sock.on("connect", () => { connectedAt = performance.now(); hold = setTimeout(() => answer(true), holdMs); });
    sock.on("data", () => answer(true));
    sock.on("close", () => (connectedAt === null ? finish({ ok: false, error: `connection to 127.0.0.1:${port} failed` }) : answer(false)));
    sock.on("error", (err: NodeJS.ErrnoException) => {
      // Before the connect: nothing listens locally, so the tunnel is down. After it: a reset by the far end, read like a close.
      if (connectedAt === null) finish({ ok: false, error: `${err.code ?? "error"}: 127.0.0.1:${port} refused (tunnel down)` });
      else answer(false);
    });
  });
}
