import { pickBackend, type Backend } from "./secrets.backend.ts";
import { readIndex, updateIndex } from "./secrets.index.ts";
import { assertSecretName } from "./secrets.names.ts";

// Writing and removing a vault entry: the value goes to the backend, the name (created, note) to the index. Shared by the
// owner's `secret set|rm` and in-process callers such as the Telegram token service; neither ever prints the value.

/** Stores `value` under `name` and records it in the index, keeping its first `created` and, with no new note, its old note. */
export async function storeSecret(name: string, value: string, opts: { note?: string; backend?: Backend } = {}): Promise<void> {
  assertSecretName(name);
  await (opts.backend ?? pickBackend()).put(name, value);
  await updateIndex((idx) => {
    const old = Object.hasOwn(idx, name) ? idx[name]! : undefined;
    const note = opts.note ?? old?.note;
    idx[name] = { created: old?.created ?? new Date().toISOString(), ...(note ? { note } : {}) };
  });
}

/** Removes `name` from the backend and the index; false when the index had no such name. */
export async function removeSecret(name: string, backend: Backend = pickBackend()): Promise<boolean> {
  assertSecretName(name);
  if (!Object.hasOwn(await readIndex(), name)) return false;
  await backend.remove(name);
  await updateIndex((idx) => { delete idx[name]; });
  return true;
}
