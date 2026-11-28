import { CliError } from "../cli.error.ts";
import { StaleConfigError, withConfigLock } from "../config/config.apply.ts";
import { parseSettings } from "../install/install.target.ts";
import type { WritableScope } from "../server/claude.types.ts";
import { maskText } from "./secret.mask.ts";
import { backupFile, etagOf, readTextCapped, writeTextAtomic } from "./text.file.ts";

// The one writer for Claude Code settings files (PLAN/17 §6 write mechanics). Refusals (managed scope, managed lock,
// claude-manager-owned keys and hooks) are the caller's job, via settings.keys.ts / hooks.read.ts, inside `mutate`.

/** Settings files over this are an error row on read and 413 on write. */
export const MAX_SETTINGS_BYTES = 1024 * 1024;
const DEFAULT_INDENT = 2;
const INDENT_RE = /^([ \t]+)\S/m;

/** The settings file changed since the page read it: 412 (errorResponse maps StaleConfigError). */
export class StaleSettingsError extends StaleConfigError {
  constructor(path: string) {
    super();
    this.message = `${path} changed on disk since this page read it; reload`;
  }
}

/** Indent of the first indented line: a tab, or that many spaces; DEFAULT_INDENT for a flat or empty file. */
export function detectIndent(text: string | undefined): string | number {
  const lead = text === undefined ? undefined : INDENT_RE.exec(text)?.[1];
  if (!lead) return DEFAULT_INDENT;
  return lead.startsWith("\t") ? "\t" : lead.length;
}

/** Backup name per PLAN/17 §6 step 5. */
export const settingsBackupName = (scope: WritableScope | undefined) => (scope ? `claude-${scope}-settings.json` : "claude-settings.json");

export interface PatchResult { etag: string; backup: string | undefined; changed: boolean }

/**
 * Under the config lock: read (1 MiB cap, 413), compare the etag (412), parse (409 "fix the JSON first", never repaired),
 * run `mutate` on the parsed object (it may throw a CliError to refuse), and when anything changed back up the old bytes
 * and write atomically with the file's own indent and a trailing newline. JSON.parse keeps key order, so unknown keys and
 * their order survive. A missing file has etag "none" and is created.
 */
export function patchSettingsFile(
  path: string,
  expectedEtag: string,
  mutate: (obj: Record<string, unknown>) => void,
  opts: { scope?: WritableScope } = {},
): Promise<PatchResult> {
  return withConfigLock(async () => {
    const before = await readTextCapped(path, MAX_SETTINGS_BYTES);
    const etag = etagOf(before);
    if (etag !== expectedEtag) throw new StaleSettingsError(path);
    let obj: Record<string, unknown>;
    try {
      obj = parseSettings(before, path);
    } catch (err) {
      // A parse error can quote the file, so it goes through the masker like any value bound for the browser.
      throw new CliError(`${maskText((err as Error).message).text}; fix the JSON first`, 1, "conflict");
    }
    const original = JSON.stringify(obj);
    mutate(obj);
    if (JSON.stringify(obj) === original) return { etag, backup: undefined, changed: false };
    const text = `${JSON.stringify(obj, null, detectIndent(before))}\n`;
    const backup = await backupFile(path, settingsBackupName(opts.scope));
    await writeTextAtomic(path, text);
    return { etag: etagOf(text), backup, changed: true };
  });
}
