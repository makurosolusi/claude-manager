import { existsSync } from "node:fs";
import { markTick } from "../host/host.lag.ts";
import { countPending, openOutbox, outboxPath } from "./feedback.db.ts";
import { refreshNewCache } from "./feedback.inbox.ts";
import { reportStuckQueue } from "./feedback.remotes.ts";
import { flush } from "./feedback.send.ts";
import { deliveredText, queueStatus } from "./feedback.status.ts";
import { RETRY_EVERY_MS } from "./feedback.types.ts";

export interface FeedbackHostDeps { log: (line: string) => void; everyMs?: number; firstMs?: number }

/** One host tick: retry what is due, report a stuck queue (on a node), then refresh the new-items count when an admin token exists. Each part reports its own failure. */
export async function feedbackTick(log: (line: string) => void): Promise<void> {
  try {
    if (existsSync(outboxPath())) {
      const db = openOutbox();
      try {
        if (countPending(db) > 0) {
          const r = await flush(db, { force: false });
          if (r.sent || r.dropped) log(`feedback: sent ${r.sent}, dropped ${r.dropped}, ${r.pending} waiting`);
          if (r.delivered) log(`feedback: ${deliveredText(r.delivered)}`);
        }
      } finally {
        db.close();
      }
    }
  } catch (err) {
    log(`feedback: retry failed: ${(err as Error).message}`);
  }
  try {
    reportStuckQueue(queueStatus());
  } catch (err) {
    log(`feedback: reporting the queue state to the principal failed: ${(err as Error).message}`);
  }
  try {
    await refreshNewCache();
  } catch (err) {
    // No reader token is the normal case (refreshNewCache then does nothing); a failure here (server down) is retried on the next tick.
    log(`feedback: ${(err as Error).message}`);
  }
}

/** Retries queued feedback every 10 minutes (with per-item backoff) inside the host. Never throws; `dispose` stops it. */
export function startFeedback(d: FeedbackHostDeps): { dispose(): void } {
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    markTick("feedback");
    void feedbackTick(d.log).finally(() => { running = false; });
  };
  const first = setTimeout(tick, d.firstMs ?? 30_000);
  const every = setInterval(tick, d.everyMs ?? RETRY_EVERY_MS);
  first.unref();
  every.unref();
  return { dispose() { clearTimeout(first); clearInterval(every); } };
}
