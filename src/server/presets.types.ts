/** /api/policy/presets contract, shared by the server and the page; pure types. */
import type { PermissionMode, PresetDef, Told } from "../policy/policy.types.ts";

export interface PresetView extends PresetDef {
  id: string;
  name: string;
  /** True for the five ready presets, which can't be changed. */
  ready: boolean;
  bestFor: string;
  notes?: string;
  /** What Claude does by itself, asks, and never does. */
  itself: string;
  asks: string;
  never: string;
  /** Why it can't be picked here; null when it can. */
  disabled: string | null;
}

/** GET /api/policy/presets, and the answer of every write. `etag` is the If-Match of every write (the same as /api/policy). */
export interface PresetsResponse {
  presets: PresetView[];
  /** The preset in effect; null = the owner's own settings. */
  active: string | null;
  /** Only while claude-manager set the active preset itself and the owner has not closed the notice: "fresh" = at install, "moved" = an update. */
  told?: Told;
  /** What is in effect now; `mode` null = not set in the user settings. */
  current: Omit<PresetDef, "mode"> & { mode: PermissionMode | null; label: string };
  /** Plain sentences the owner should know: Auto unavailable, a managed mode. */
  notes: string[];
  /** Modes nothing may pick here, with the reason. */
  blocked: Partial<Record<PermissionMode, string>>;
  /** Projects whose own settings file decides the mode. */
  projects: { name: string; path: string; effect: string }[];
  /** False when a change would be refused; `why` says so. */
  can_apply: boolean;
  why: string | null;
  can_undo: boolean;
  etag: string;
}
