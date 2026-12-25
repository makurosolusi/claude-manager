import type { SettingSpec } from "../../claude/settings.schema.ts";
import type { EditableKind, WritableScope } from "../../server/claude.types.ts";
import { catalogEntry } from "@/lib/claude.settings.catalog.ts";
import { SETTINGS_SAY } from "@/lib/claude.settings.words.ts";

// Which control edits a setting, and how a control's draft turns into the value that is saved. Pure, so it is testable.

/** An enum with at most this many options is a radio group; more is a select. */
export const RADIO_MAX = 4;
export type ControlKind = "switch" | "radio" | "select" | "number" | "combobox" | "text" | "chips" | "json" | "env";

/** The control for an edit kind: the spec's suggestions decide combobox over plain text. */
export function controlFor(kind: EditableKind, spec?: Pick<SettingSpec, "suggestions"> | null): ControlKind {
  switch (kind.type) {
    case "bool": return "switch";
    case "enum": return kind.values.length <= RADIO_MAX ? "radio" : "select";
    case "int": return "number";
    case "string": return spec?.suggestions?.length ? "combobox" : "text";
    case "list": return "chips";
    case "json": return "json";
    case "env": return "env";
  }
}

/** The spec behind a row: the catalog entry of that exact key, a plugin switch, or null for a free JSON key. */
export function specFor(key: string): SettingSpec | null {
  const hit = catalogEntry(key);
  if (hit?.exact) return hit;
  return key.startsWith("enabledPlugins.") ? { type: "boolean", default: null, defaultNote: "a plugin is on once installed" } : null;
}

/** A list row's value is `{ value, source }[]` when several files merge, or the plain array of a non-merging key. */
const entryValue = (e: unknown): { value: unknown; source?: string } =>
  typeof e === "object" && e !== null && "value" in e ? (e as { value: unknown; source?: string }) : { value: e };

/** Draft of a non-env value: booleans stay booleans, lists are string arrays, JSON is text, the rest is the input's text. A list shows only `scope`'s own entries. */
export function draftOf(kind: EditableKind, v: unknown, scope?: WritableScope): unknown {
  if (kind.type === "bool") return v === true;
  if (kind.type === "list") {
    const entries = Array.isArray(v) ? v.map(entryValue) : [];
    return entries.filter((e) => scope === undefined || e.source === undefined || e.source === scope).map((e) => String(e.value));
  }
  if (kind.type === "json") return v === undefined ? "" : JSON.stringify(v, null, 2);
  return v === undefined || v === null ? "" : String(v);
}

/** The value a draft saves as; `null` deletes the key from the chosen file. */
export function valueOf(kind: EditableKind, draft: unknown): unknown {
  if (kind.type === "bool") return draft === true;
  if (kind.type === "list") return (draft as string[]).length ? draft : null;
  if (kind.type === "json") return String(draft).trim() === "" ? null : JSON.parse(String(draft));
  return draft === "" ? null : kind.type === "int" ? Number(draft) : draft;
}

/** Why a draft can't be saved yet (shown under the control), or null when it can. */
export function draftError(kind: EditableKind, draft: unknown): string | null {
  if (kind.type === "json" && String(draft).trim() !== "") {
    try { JSON.parse(String(draft)); } catch (err) { return SETTINGS_SAY().notJson((err as Error).message); }
  }
  if (kind.type === "int" && draft !== "") {
    const n = Number(draft);
    if (!Number.isInteger(n) || n < kind.min || n > kind.max) return SETTINGS_SAY().wholeNumber(kind.min, kind.max);
  }
  return null;
}
