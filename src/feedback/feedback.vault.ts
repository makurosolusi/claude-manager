import { readIndex } from "../secrets/secrets.index.ts";
import { pickBackend } from "../secrets/secrets.backend.ts";

const READ_TIMEOUT_MS = 3000;

/**
 * One vault value, or null when it is missing, unreadable, or the store would not answer in time (a keychain that wants a
 * prompt hangs, and nothing here may wait for a person). The value is trimmed and never logged.
 */
export async function readVaultValue(name: string): Promise<string | null> {
  try {
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), READ_TIMEOUT_MS).unref());
    const v = await Promise.race([pickBackend().read(name), timeout]);
    return v?.trim() || null; // null on any failure on purpose: callers treat "no token" as queue-and-hint, doctor shows it
  } catch {
    return null;
  }
}

/** Every vault value that can be read without a prompt, for masking. Names come from the index; a failing one is skipped. */
export async function readableVaultValues(): Promise<string[]> {
  const names = Object.keys(await readIndex().catch(() => ({})));
  const values = await Promise.all(names.map(readVaultValue));
  return values.filter((v): v is string => v !== null);
}

/** Every name in the index with its value, or null when it gave none in time: for a caller that keeps what it knew before. Rejects when the
 *  index itself can't be read. */
export async function vaultValuesByName(): Promise<Map<string, string | null>> {
  const names = Object.keys(await readIndex());
  return new Map(await Promise.all(names.map(async (name) => [name, await readVaultValue(name)] as const)));
}
