import { statSync } from "node:fs";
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

/** Changes whenever the index is written (a secret saved, used or removed), without reading it. A file that is missing or can't be looked at
 *  has a signature too: `readIndex` says what is wrong with it. */
export function indexSignature(): string {
  try {
    const s = statSync(indexPath());
    return `${s.mtimeMs}:${s.size}`;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code ?? "unreadable";
  }
}

/** Reads the index, lets `fn` change it, writes it back. */
export async function updateIndex(fn: (idx: SecretIndex) => void): Promise<void> {
  const idx = await readIndex();
  fn(idx);
  await writeJson(indexPath(), idx);
}
