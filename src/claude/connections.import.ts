import { CliError } from "../cli.error.ts";
import type { WritableScope } from "../server/claude.types.ts";
import { gitRoot, writablePath } from "./claude.paths.ts";
import { loadList, StaleConnectionError, writeList } from "./connection.store.ts";
import type { ConnEntry } from "./connections.types.ts";
import { parseBaseUrl, parseToken } from "./connection.parse.ts";
import { MAX_CONNECTIONS } from "./connections.input.ts";
import { etagOf, readTextCapped } from "./text.file.ts";
import { MAX_SETTINGS_BYTES, patchSettingsFile } from "./settings.write.ts";

// "Move to Connections": the owner's click moves a proxy URL and token set in a Claude settings file's `env` into the
// connection list (appended last): the variables are removed from that file first, then the list is saved. Never done silently.

const MOVED = ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN"];
const SCOPES: readonly WritableScope[] = ["user", "project", "local"];
type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Owner only: moves ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN from `scope` (project/local need `cwd`) into the list. */
export async function importSettingsEnv(scope: unknown, cwd: unknown, etag: string, now = new Date()): Promise<void> {
  if (typeof scope !== "string" || !SCOPES.includes(scope as WritableScope)) throw new CliError('scope: expected "user", "project" or "local"');
  if (scope !== "user" && (typeof cwd !== "string" || !cwd.startsWith("/"))) throw new CliError("cwd: the project folder (absolute path) is needed for this scope");
  const path = writablePath(scope as WritableScope, scope === "user" ? null : gitRoot(cwd as string))!;
  const { list, etag: listEtag } = loadList();
  if (listEtag !== etag) throw new StaleConnectionError();
  if (list.entries.length >= MAX_CONNECTIONS) throw new CliError(`at most ${MAX_CONNECTIONS} connections; remove one first`, 1, "conflict");
  const before = await readTextCapped(path, MAX_SETTINGS_BYTES);
  let entry: ConnEntry | undefined;
  const patched = await patchSettingsFile(path, etagOf(before), (obj) => {
    const env = isObj(obj.env) ? obj.env : {};
    if (typeof env.ANTHROPIC_AUTH_TOKEN !== "string" || typeof env.ANTHROPIC_BASE_URL !== "string") {
      throw new CliError(`${scope} settings: Move needs ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN there; add other keys in Connections by hand`, 1, "conflict");
    }
    const ids = new Set(list.entries.map((e) => e.id));
    let id = `from-${scope}`;
    for (let n = 2; ids.has(id); n++) id = `from-${scope}-${n}`;
    entry = { id, name: `From ${scope} settings`, kind: "token", baseUrl: parseBaseUrl(env.ANTHROPIC_BASE_URL), token: parseToken(env.ANTHROPIC_AUTH_TOKEN), tokenSetAt: now.toISOString() };
    const rest: Obj = { ...env };
    for (const k of MOVED) delete rest[k]; // an ANTHROPIC_API_KEY there is not moved, so it stays
    if (Object.keys(rest).length) obj.env = rest;
    else delete obj.env;
  }, { scope: scope as WritableScope });
  // The list is written only once the settings file no longer sets the token; if this write fails, the settings
  // backup still holds it (named in the error, never the value).
  try {
    writeList({ ...list, setAt: now.toISOString(), source: "ui", entries: [...list.entries, entry!] }, etag);
  } catch (err) {
    throw new Error(`moved out of ${path} but saving the connection list failed (${(err as Error).message}); the old settings are in ${patched.backup ?? "its backup"}`, { cause: err });
  }
}
