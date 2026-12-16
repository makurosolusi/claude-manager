import type { DoctorCheck } from "../commands/doctor.types.ts";
import { fixRun } from "../commands/doctor.types.ts";
import { queueStatus } from "./feedback.status.ts";
import type { QueueReason } from "./feedback.view.types.ts";

// The guide test runs every `claude-manager …` string through the real parser, so these stay literal and valid.
/** The fix for each reason reports wait; "server-error" clears by itself, so it gets no warning. */
const FIX: Record<Exclude<QueueReason, "server-error">, string> = {
  paused: "Fix: none needed, the server is not taking reports for now (503) and the host retries after its wait",
  unauthorized: "Fix: this server is an older version that still wants a device token; update the server, reports stay queued",
  "rate-limited": "Fix: none needed, the server is rate-limiting this machine (429) and the host retries after its wait",
  unreachable: "Fix: check the server address (`claude-manager config get feedbackUrl`) and this machine's network",
  "bad-url": `The server address is not usable (https only, http for localhost). ${fixRun("claude-manager config set feedbackUrl <url>")}`,
};

/** A warning with its fix while reports wait and cannot leave (503, 401, 429, unreachable). Silent otherwise: no token is needed to send. */
export async function checkFeedback(): Promise<DoctorCheck[]> {
  const q = queueStatus();
  if (q.waiting > 0 && q.reason && q.reason !== "server-error") {
    const last = q.lastError ? ` (${q.lastError})` : "";
    return [{ ok: "warn", label: `feedback: ${q.waiting} report${q.waiting === 1 ? "" : "s"} waiting, ${q.reason}${last}. ${FIX[q.reason]}` }];
  }
  return [];
}
