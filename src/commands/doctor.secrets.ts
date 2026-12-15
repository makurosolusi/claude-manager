import { randomBytes } from "node:crypto";
import { type Backend, pickBackend, plainFile, type SecretStoreStatus, secretStoreStatus } from "../secrets/secrets.backend.ts";
import type { DoctorCheck } from "./doctor.types.ts";

/** A throwaway name that is never in the index, so the probe can't touch a real secret. */
export const PROBE_NAME = "claude-manager-doctor-probe";

export interface SecretProbeDeps { backend?: Backend; status?: () => Promise<SecretStoreStatus> }

/**
 * Writes, reads back and deletes a random value under PROBE_NAME in the store secrets go to now. The value is never
 * shown. A store that works but is the fallback file store is a warning with the reason and the fix.
 */
export async function checkSecretStore(d: SecretProbeDeps = {}): Promise<DoctorCheck> {
  const status = await (d.status ?? secretStoreStatus)();
  // in fallback, the file store is where writes go; deleting through the keychain would fail while it is locked
  const backend = status.store === "file" ? plainFile : d.backend ?? pickBackend();
  const value = randomBytes(16).toString("hex");
  try {
    await backend.put(PROBE_NAME, value);
    const back = await backend.read(PROBE_NAME);
    await backend.remove(PROBE_NAME);
    if (back !== value) throw new Error("the value read back differs from the one written");
  } catch (err) {
    const fix = status.fix ? `Fix: unlock it with: ${status.fix}` : `Fix: check that ${status.label} can be written, then run "claude-manager doctor"`;
    const why = (err as Error).message;
    return { ok: false, label: `secret store (${status.label}): write, read and delete probe failed: ${why}${why.includes("Fix:") ? "" : `. ${fix}`}` };
  }
  if (status.reason) return { ok: "warn", label: `secret store: ${status.label} works; ${status.reason}. Fix: unlock the login keychain with: ${status.fix}, then run "claude-manager host restart"` };
  return { ok: true, label: `secret store: ${status.label} (write, read and delete work)` };
}
