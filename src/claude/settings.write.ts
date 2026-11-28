import { basename } from "node:path";
import { CliError } from "../cli.error.ts";
import { StaleConfigError, withConfigLock } from "../config/config.apply.ts";
import { parseSettings } from "../install/install.target.ts";
import type { WritableScope } from "../server/claude.types.ts";
import { maskText } from "./secret.mask.ts";
import { assertWritablePath, backupFile,backupSuffixFor, etagOf, readTextCapped, writeTextAtomic } from "./text.file.ts";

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
    this.message = `${basename(path)} changed on disk since this page read it; reload`;
  }
}

/** Indent of the first indented line: a tab, or that many spaces; DEFAULT_INDENT for a flat or empty file. */
export function detectIndent(text: string | undefined): string | number {
  const lead = text === undefined ? undefined : INDENT_RE.exec(text)?.[1];
  if (!lead) return DEFAULT_INDENT;
  return lead.startsWith("\t") ? "\t" : lead.length;
}

/** 409 text for a file that doesn't parse; Claude Code may be mid-write, so retrying comes before hand-fixing. */
export const PARSE_ERROR_HINT = "couldn't parse this file (it may be mid-write by Claude Code); reload and try again. If it persists, fix the JSON";

export interface PatchResult { etag: string; backup: string | undefined; changed: boolean }

/**
 * Under the config lock: refuse a target linked outside the roots (409, nothing read), read (1 MiB cap, 413), compare the etag (412), parse (409 PARSE_ERROR_HINT, never repaired),
 * run `mutate` on the parsed object (it may throw a CliError to refuse), and when anything changed back up the old bytes
 * (suffix per real file) and write atomically with the file's own indent, line endings and a trailing newline. JSON.parse keeps key order, so unknown keys and
 * their order survive. A missing file has etag "none" and is created.
 */
export function patchSettingsFile(
  path: string,
  expectedEtag: string,
  mutate: (obj: Record<string, unknown>) => void,
  opts: { scope?: WritableScope } = {},
): Promise<PatchResult> {
  return withConfigLock(async () => {
    // 409 before anything is read: a settings file linked outside the roots is never parsed or quoted in an error.
    assertWritablePath(path);
    const before = await readTextCapped(path, MAX_SETTINGS_BYTES);
    const etag = etagOf(before);
    if (etag !== expectedEtag) throw new StaleSettingsError(path);
    let obj: Record<string, unknown>;
    try {
      obj = parseSettings(before, path);
    } catch (err) {
      // A parse error can quote the file, so it goes through the masker like any value bound for the browser.
      throw new CliError(`${maskText((err as Error).message).text}: ${PARSE_ERROR_HINT}`, 1, "conflict");
    }
    const original = JSON.stringify(obj);
    mutate(obj);
    if (JSON.stringify(obj) === original) return { etag, backup: undefined, changed: false };
    const lf = `${JSON.stringify(obj, null, detectIndent(before))}\n`;
    const text = before?.includes("\r\n") ? lf.replaceAll("\n", "\r\n") : lf;
    const backup = await backupFile(path, backupSuffixFor("settings", opts.scope ?? "any", path));
    await writeTextAtomic(path, text);
    return { etag: etagOf(text), backup, changed: true };
  });
}
