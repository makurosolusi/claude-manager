import type { SessionInfo } from "../../server/agents.types.ts";

// The new dashboard page's half of "Apply now": when /api/session reports a change waiting, the page that loaded from
// the new address proves it arrived by sending that change's one-time code. No import of api.write: it calls this.

export const CONFIRM_PATH = "/api/dashboard/rebind/confirm";

/** Confirms the pending address change this page was opened for; a failure is logged, the server then reverts by itself. */
export async function confirmPendingBind(s: SessionInfo, send: typeof fetch = fetch): Promise<void> {
  if (!s.pendingBind || !s.token) return;
  try {
    const res = await send(CONFIRM_PATH, {
      method: "POST",
      headers: { "X-CM-Token": s.token, "Content-Type": "application/json" },
      body: JSON.stringify({ nonce: s.pendingBind.nonce }),
    });
    if (!res.ok) console.warn(`dashboard address confirm refused (${res.status})`);
  } catch (err) {
    console.warn(`dashboard address confirm failed: ${(err as Error).message}`);
  }
}
