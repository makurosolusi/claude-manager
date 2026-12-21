import { loadManifest, type Manifest } from "../install/install.manifest.ts";
import { parseSettings } from "../install/install.target.ts";
import type { ClaudeProject, ClaudeScope, EffectiveKey, SettingsSource, SettingsView, WritableScope } from "../server/claude.types.ts";
import { settingsFiles, writablePath, type SettingsFile } from "./claude.paths.ts";
import { displayPath, tildify, tildifyDeep } from "./path.display.ts";
import { maskDeep, maskText } from "./secret.mask.ts";
import { coveredBy, EDITABLE_KEYS, editableKind, NON_MERGING_KEYS, ownedKeys, whyNotEditable } from "./settings.keys.ts";
import { MAX_SETTINGS_BYTES } from "./settings.write.ts";
import { assertWritablePath, etagOf, isHardLinked, readTextCapped } from "./text.file.ts";
import { CliError } from "../cli.error.ts";

// Settings files and the effective merge for one project (PLAN/17 §5). An approximation: `/status` in a session is
// authoritative, and `--settings` and env vars aren't visible here.

/** One file with its view row and its unmasked parse (server-side only; never sent). */
export interface LoadedSource { file: SettingsFile; source: SettingsSource; parsed: Record<string, unknown> | null }

/** Options the tests inject. */
export interface ReadOpts { managed?: () => string[] }

const WRITABLE_SCOPES: readonly WritableScope[] = ["user", "project", "local"];
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Error row text for a settings file whose real path is outside its write roots (or a hard link); nothing of it is read. */
export const LINKED_OUTSIDE_ERROR = "this file is a link to somewhere else";

/**
 * True when `path` resolves outside the roots a write to it would accept (assertWritablePath), or is hard linked. Managed
 * files are not checked: they are admin-owned and their keys must keep locking the page.
 */
function linkedOutside(path: string): boolean {
  try {
    assertWritablePath(path);
  } catch (err) {
    if (err instanceof CliError) return true;
    throw err;
  }
  return isHardLinked(path);
}

/**
 * Reads every settings file for `cwd`, lowest precedence first. A missing file is a row; an unreadable, oversized or
 * broken one is an error row; one linked outside its roots is an error row with nothing read.
 */
export async function readSources(cwd: string | null, opts: ReadOpts = {}): Promise<LoadedSource[]> {
  return Promise.all(
    settingsFiles(cwd, opts.managed).map(async (file): Promise<LoadedSource> => {
      const readOnly = file.scope === "managed" || file.legacy === true;
      const row = { scope: file.scope, path: displayPath(file.path), readOnly }; // the raw path stays in `file.path`, server side only
      let text: string | undefined;
      try {
        if (file.scope !== "managed" && linkedOutside(file.path)) {
          return { file, parsed: null, source: { ...row, exists: true, etag: "none", error: LINKED_OUTSIDE_ERROR, raw: null } };
        }
        text = await readTextCapped(file.path, MAX_SETTINGS_BYTES);
      } catch (err) {
        return { file, parsed: null, source: { ...row, exists: true, etag: "none", error: `read ${file.path}: ${msg(err)}`, raw: null } };
      }
      const base = { ...row, exists: text !== undefined, etag: etagOf(text) };
      try {
        const parsed = text === undefined ? null : parseSettings(text, file.path);
        return { file, parsed, source: { ...base, error: null, raw: parsed === null ? null : tildifyDeep(maskDeep(parsed)) } };
      } catch (err) {
        return { file, parsed: null, source: { ...base, error: maskText(msg(err)).text, raw: null } }; // a parse error can quote the file
      }
    }),
  );
}

/** Leaf dot paths of a settings object: objects recurse, arrays, scalars and the non-merging keys are leaves. */
export function flatten(obj: Record<string, unknown>, prefix = "", out = new Map<string, unknown>()): Map<string, unknown> {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v) && Object.keys(v).length && !(prefix === "" && NON_MERGING_KEYS.has(k))) flatten(v, path, out);
    else out.set(path, v);
  }
  return out;
}

/** Dot paths the managed files set (unmasked parse); any of them, or a parent of a key, locks that key. */
export function managedKeysOf(sources: LoadedSource[]): Set<string> {
  const out = new Set<string>();
  for (const s of sources) if (s.file.scope === "managed" && s.parsed) for (const k of flatten(s.parsed).keys()) out.add(k);
  return out;
}

interface Contribution { scope: ClaudeScope; path: string; value: unknown }

function mergeOne(key: string, list: Contribution[], managedKeys: Set<string>, manifest: Manifest): EffectiveKey {
  const top = list[list.length - 1]!;
  const cmOwned = list.some((c) => c.scope !== "managed" && coveredBy(ownedKeys(manifest, c.path), key));
  const lockedBy = coveredBy(managedKeys, key) ? "managed" : cmOwned ? "claude-manager" : null;
  const editable = editableKind(key);
  const why = editable || lockedBy ? null : whyNotEditable(key);
  const base = { key, source: top.scope, editable, lockedBy, ...(why ? { why } : {}) } as const;
  if (!NON_MERGING_KEYS.has(key) && list.every((c) => Array.isArray(c.value))) {
    const seen = new Set<string>();
    const entries: { value: unknown; source: ClaudeScope }[] = [];
    for (const c of list) {
      for (const v of c.value as unknown[]) {
        const id = JSON.stringify(v);
        if (seen.has(id)) continue;
        seen.add(id);
        entries.push({ value: v, source: c.scope });
      }
    }
    return { ...base, value: entries, overridden: [] };
  }
  return { ...base, value: top.value, overridden: list.slice(0, -1).reverse().map((c) => ({ scope: c.scope, value: c.value })) };
}

/** Rows for allowlisted keys no file sets (`source` null), so the page can set them; managed and claude-manager locks still apply. */
function unsetKeys(sources: LoadedSource[], set: ReadonlySet<string>, managedKeys: Set<string>, manifest: Manifest): EffectiveKey[] {
  const owned = sources.filter((s) => s.file.scope !== "managed").map((s) => ownedKeys(manifest, s.file.path));
  return Object.entries(EDITABLE_KEYS).filter(([key]) => !set.has(key)).map(([key, editable]) => ({
    key, value: undefined, source: null, overridden: [], editable,
    lockedBy: coveredBy(managedKeys, key) ? "managed" : owned.some((o) => coveredBy(o, key)) ? "claude-manager" : null,
  }));
}

/**
 * The effective keys: scalars from the highest scope (the others listed as overridden, highest first), arrays as the
 * deduped concatenation with a source per entry (`value` is `{ value, source }[]`), the non-merging keys whole, then
 * the allowlisted keys nobody sets. Masked.
 */
export function effectiveKeys(sources: LoadedSource[], manifest: Manifest): EffectiveKey[] {
  const byKey = new Map<string, Contribution[]>();
  for (const s of sources) {
    if (!s.parsed) continue;
    for (const [key, value] of flatten(maskDeep(s.parsed) as Record<string, unknown>)) {
      const list = byKey.get(key) ?? [];
      // HOME shows as ~, except in allowlisted values: the edit dialog prefills them, and a save must write back what was read.
      list.push({ scope: s.file.scope, path: s.file.path, value: editableKind(key) ? value : tildifyDeep(value) });
      byKey.set(key, list);
    }
  }
  const managedKeys = managedKeysOf(sources);
  const set = [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, list]) => mergeOne(key, list, managedKeys, manifest));
  return [...set, ...unsetKeys(sources, new Set(byKey.keys()), managedKeys, manifest)];
}

/** The etag of the exact file a write to each scope goes to (never the read-only legacy copy). */
export function writableEtags(sources: LoadedSource[], root: string | null): Partial<Record<WritableScope, string>> {
  const out: Partial<Record<WritableScope, string>> = {};
  for (const scope of WRITABLE_SCOPES) {
    const path = writablePath(scope, root);
    const hit = path === undefined ? undefined : sources.find((s) => s.file.path === path);
    if (hit) out[scope] = hit.source.etag;
  }
  return out;
}

/** GET /api/claude/settings body; `project` null = user and managed scopes only. */
export async function readSettingsView(project: ClaudeProject | null, opts: ReadOpts = {}): Promise<SettingsView> {
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  const warnings = sources.filter((s) => s.source.error).map((s) => `${s.file.path}: ${s.source.error}`);
  for (const s of sources) {
    if (s.file.legacy && s.source.exists) warnings.push(`${s.file.path} is an older local settings copy Claude Code still reads; it is shown read-only`);
  }
  return {
    project: project ? displayPath(project.cwd) : null, sources: sources.map((s) => s.source), effective: effectiveKeys(sources, manifest),
    writableEtags: writableEtags(sources, project?.root ?? null), warnings: warnings.map(tildify),
  };
}
