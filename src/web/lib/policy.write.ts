import type { PolicyInput, PolicyWriteResult, SleepInput, SleepReport } from "../../server/policy.types.ts";
import { getJson } from "./api.client.ts";
import { ApiWriteError, sendJson } from "./api.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { stale: "Could not save. It was changed elsewhere since you opened this page. Reload, then try again." },
  { stale: "Gagal menyimpan. Sudah diubah di tempat lain sejak Anda membuka halaman ini. Muat ulang, lalu coba lagi." },
);

const BASE = "/api/policy";

/** Sets the protection mode, the cells set by hand, or both; applied at once. */
export const savePolicy = (input: PolicyInput, etag: string): Promise<PolicyWriteResult> => sendJson("PUT", BASE, input, etag);

/** Starts sleep mode in the dashboard's project. */
export const startSleep = (input: Omit<SleepInput, "confirm">, etag: string): Promise<PolicyWriteResult> =>
  sendJson("PUT", `${BASE}/sleep`, input, etag);

/** Ends sleep mode now (also finishes an expired one); the report stays. */
export const wakeUp = (etag: string): Promise<PolicyWriteResult> => sendJson("DELETE", `${BASE}/sleep`, undefined, etag);

/** Report text per session; defaults to the current or last sleep. */
export const fetchSleepReport = (since?: string, session?: string): Promise<SleepReport> =>
  getJson(`${BASE}/sleep/report`, { since, session });

export interface Failure { text: string; reload: boolean }
/** A failed write in words; a 412 asks for a reload, everything else shows the server's message. */
export function policyFailure(err: unknown): Failure {
  if (!(err instanceof ApiWriteError)) return { text: err instanceof Error ? err.message : String(err), reload: false };
  if (err.status === 412) return { text: SAY().stale, reload: true };
  return { text: err.serverMessage, reload: false };
}
