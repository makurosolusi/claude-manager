import { randomBytes } from "node:crypto";
import { type Backend, pickBackend, plainFile, recheckSecretStore, type SecretStoreStatus, secretStoreStatus } from "../secrets/secrets.backend.ts";
import { DOCTOR_PROBE_SECRET } from "../secrets/secrets.names.ts";
import type { DoctorCheck } from "./doctor.types.ts";

export interface SecretProbeDeps { backend?: Backend; status?: () => Promise<SecretStoreStatus> }

/** Deletes the probe item; a failure is returned as text (the probe never hides it). */
async function cleanUp(backend: Backend): Promise<string | null> {
  try {
    await backend.remove(DOCTOR_PROBE_SECRET);
    return null;
  } catch (err) {
    return `could not delete the probe item ${DOCTOR_PROBE_SECRET}: ${(err as Error).message}`;
  }
}

/**
 * Writes, reads back and deletes a random value under the reserved DOCTOR_PROBE_SECRET in the store secrets go to now;
 * the value is never shown. The store is read again afterwards, so a fallback during the probe is reported. A store
 * that works but is the fallback file store is a warning with the reason and the fix.
 */
export async function checkSecretStore(d: SecretProbeDeps = {}): Promise<DoctorCheck> {
  const status = d.status ?? (() => secretStoreStatus());
  recheckSecretStore();
  const before = await status();
  // in fallback, the file store is where writes go; deleting through the keychain would fail while it is locked
  const backend = before.store === "file" ? plainFile : d.backend ?? pickBackend();
  const value = randomBytes(16).toString("hex");
  let failed: string | null = null;
  try {
    await backend.put(DOCTOR_PROBE_SECRET, value);
    if ((await backend.read(DOCTOR_PROBE_SECRET)) !== value) failed = "the value read back differs from the one written";
  } catch (err) {
    failed = (err as Error).message;
  } finally {
    const left = await cleanUp(backend);
    failed ??= left;
  }
  if (failed) {
    const fix = before.fix ? `Fix: unlock it with: ${before.fix}` : `Fix: check that ${before.label} can be written, then run "claude-manager doctor"`;
    return { ok: false, label: `secret store (${before.label}): write, read and delete probe failed: ${failed}${failed.includes("Fix:") ? "" : `. ${fix}`}` };
  }
  const after = await status(); // no recheck: a write refused during the probe is in the cache
  if (after.reason) return { ok: "warn", label: `secret store: ${after.label} works; ${after.reason}. Fix: unlock the login keychain with: ${after.fix}, then run "claude-manager host restart"` };
  return { ok: true, label: `secret store: ${after.label} (write, read and delete work)` };
}

/** doctor's "Secrets" section. */
export const secretsSection = async (): Promise<[string, DoctorCheck[]]> => ["Secrets", [await checkSecretStore()]];
