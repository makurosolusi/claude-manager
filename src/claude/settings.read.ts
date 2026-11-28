import { loadManifest, type Manifest } from "../install/install.manifest.ts";
import { parseSettings } from "../install/install.target.ts";
import type { ClaudeProject, ClaudeScope, EffectiveKey, SettingsSource, SettingsView } from "../server/claude.types.ts";
import { settingsFiles, type SettingsFile } from "./claude.paths.ts";
import { maskDeep, maskText } from "./secret.mask.ts";
import { coveredBy, editableKind, NON_MERGING_KEYS, ownedKeys } from "./settings.keys.ts";
import { MAX_SETTINGS_BYTES } from "./settings.write.ts";
import { etagOf, readTextCapped } from "./text.file.ts";

// Settings files and the effective merge for one project (PLAN/17 §5). An approximation: `/status` in a session is
// authoritative, and `--settings` and env vars aren't visible here.

/** One file with its view row and its unmasked parse (server-side only; never sent). */
export interface LoadedSource { file: SettingsFile; source: SettingsSource; parsed: Record<string, unknown> | null }

/** Options the tests inject. */
export interface ReadOpts { managed?: () => string[] }

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));
const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads every settings file for `cwd`, lowest precedence first. A missing file is a row; an unreadable, oversized or broken one is an error row. */
export async function readSources(cwd: string | null, opts: ReadOpts = {}): Promise<LoadedSource[]> {
  return Promise.all(
    settingsFiles(cwd, opts.managed).map(async (file): Promise<LoadedSource> => {
      const readOnly = file.scope === "managed" || file.legacy === true;
      const row = { scope: file.scope, path: file.path, readOnly };
      let text: string | undefined;
      try {
        text = await readTextCapped(file.path, MAX_SETTINGS_BYTES);
      } catch (err) {
        return { file, parsed: null, source: { ...row, exists: true, etag: "none", error: `read ${file.path}: ${msg(err)}`, raw: null } };
      }
      const base = { ...row, exists: text !== undefined, etag: etagOf(text) };
      try {
        const parsed = text === undefined ? null : parseSettings(text, file.path);
        return { file, parsed, source: { ...base, error: null, raw: parsed === null ? null : maskDeep(parsed) } };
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
  const base = { key, source: top.scope, editable: editableKind(key), lockedBy } as const;
  if (list.every((c) => Array.isArray(c.value))) {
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

/**
 * The effective keys: scalars from the highest scope (the others listed as overridden, highest first), arrays as the
 * deduped concatenation with a source per entry (`value` is `{ value, source }[]`), the non-merging keys whole. Masked.
 */
export function effectiveKeys(sources: LoadedSource[], manifest: Manifest): EffectiveKey[] {
  const byKey = new Map<string, Contribution[]>();
  for (const s of sources) {
    if (!s.parsed) continue;
    for (const [key, value] of flatten(maskDeep(s.parsed) as Record<string, unknown>)) {
      const list = byKey.get(key) ?? [];
      list.push({ scope: s.file.scope, path: s.file.path, value });
      byKey.set(key, list);
    }
  }
  const managedKeys = managedKeysOf(sources);
  return [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, list]) => mergeOne(key, list, managedKeys, manifest));
}

/** GET /api/claude/settings body; `project` null = user and managed scopes only. */
export async function readSettingsView(project: ClaudeProject | null, opts: ReadOpts = {}): Promise<SettingsView> {
  const [sources, manifest] = await Promise.all([readSources(project?.cwd ?? null, opts), loadManifest()]);
  const warnings = sources.filter((s) => s.source.error).map((s) => `${s.file.path}: ${s.source.error}`);
  for (const s of sources) {
    if (s.file.legacy && s.source.exists) warnings.push(`${s.file.path} is an older local settings copy Claude Code still reads; it is shown read-only`);
  }
  return { project: project?.cwd ?? null, sources: sources.map((s) => s.source), effective: effectiveKeys(sources, manifest), warnings };
}
