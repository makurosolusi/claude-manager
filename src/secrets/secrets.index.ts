import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { readJson, writeJson } from "../storage/json.file.ts";

/** What the index keeps about a secret: never the value. */
export interface SecretMeta { created: string; lastUsed?: string; note?: string }
export type SecretIndex = Record<string, SecretMeta>;

const indexPath = () => join(appDir(), "secrets.json");

/** Names, created, last used and notes of every secret. */
export async function readIndex(): Promise<SecretIndex> {
  return (await readJson<SecretIndex>(indexPath())) ?? {};
}

/** Reads the index, lets `fn` change it, writes it back. */
export async function updateIndex(fn: (idx: SecretIndex) => void): Promise<void> {
  const idx = await readIndex();
  fn(idx);
  await writeJson(indexPath(), idx);
}
