import type { DoctorCheck } from "../commands/doctor.types.ts";
import { fixRun } from "../commands/doctor.types.ts";
import { queueStatus } from "./feedback.status.ts";
import { DEVICE_TOKEN_NAME, TOKEN_HINT } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";
import type { QueueReason } from "./feedback.view.types.ts";

/** Where the owner fixes feedback tokens in the dashboard. */
const SETTINGS = "Settings › Feedback in the dashboard";

/** The fix for each reason reports wait; "server-error" clears by itself, so it gets no warning. */
const FIX: Record<Exclude<QueueReason, "server-error">, string> = {
  "no-token": `${fixRun("claude-manager secret set cm-feedback-token")}, or set the device token in ${SETTINGS}`,
  unauthorized: `Fix: the server does not know this device token (401); on an Admin computer press Enroll in ${SETTINGS} (or, with an older server, Generate and put the lines in the server env)`,
  "rate-limited": "Fix: none needed, the server is rate-limiting this device (429) and the host retries after its wait",
  unreachable: `Fix: check the server URL and this machine's network with Test in ${SETTINGS}`,
  "bad-url": `Fix: the server URL is not usable (https only, http for localhost); correct it in ${SETTINGS}`,
};

/**
 * A warning with its fix while reports wait and cannot leave (no token, 401, 429, unreachable). With no token and
 * nothing waiting, one info line. Silent when sending works.
 */
export async function checkFeedback(): Promise<DoctorCheck[]> {
  const hasToken = (await readVaultValue(DEVICE_TOKEN_NAME)) !== null;
  const q = queueStatus(hasToken);
  if (q.waiting > 0 && q.reason && q.reason !== "server-error") {
    const last = q.lastError && q.reason !== "no-token" ? ` (${q.lastError})` : "";
    return [{ ok: "warn", label: `feedback: ${q.waiting} report${q.waiting === 1 ? "" : "s"} waiting, ${q.reason}${last}. ${FIX[q.reason]}` }];
  }
  if (!hasToken) return [{ ok: true, label: `feedback: no device token, ${q.waiting} item${q.waiting === 1 ? "" : "s"} queued; ${TOKEN_HINT}` }];
  return [];
}
