import type { ModelFamily } from "./model.tier.ts";

/** Colour classes for one hue: tinted badge, text-only, and mark (dot/bar) fill. Static strings so Tailwind can see them. */
export interface HueClasses {
  badge: string;
  text: string;
  dot: string;
}

/** Semantic tone keys (PLAN/05 §1.4). */
export type ToneKey = "success" | "warning" | "danger" | "info" | "neutral";
/** Preset-role colour slot (1 = manager … 6 = writer, 7 = steward, 8 = releaser, 9 = tester, 10 = debugger, 11 = seo, 12 = toolsmith, 13 = critic). */
export type RoleSlot = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13;

/** Role as served by `/api/meta` `roles`; `source` tells presets from custom roles. */
export interface RoleMeta {
  name: string;
  tier: "think" | "work" | "basic";
  source: "preset" | "custom";
}

/** Model-family hues (the only data hue that means "family"). */
export const FAMILY_CLASSES: Record<ModelFamily, HueClasses> = {
  opus: { badge: "border-model-opus-border bg-model-opus-bg text-model-opus-fg", text: "text-model-opus-fg", dot: "bg-model-opus" },
  sonnet: { badge: "border-model-sonnet-border bg-model-sonnet-bg text-model-sonnet-fg", text: "text-model-sonnet-fg", dot: "bg-model-sonnet" },
  haiku: { badge: "border-model-haiku-border bg-model-haiku-bg text-model-haiku-fg", text: "text-model-haiku-fg", dot: "bg-model-haiku" },
  fable: { badge: "border-model-fable-border bg-model-fable-bg text-model-fable-fg", text: "text-model-fable-fg", dot: "bg-model-fable" },
  other: { badge: "border-model-other-border bg-model-other-bg text-model-other-fg", text: "text-model-other-fg", dot: "bg-model-other" },
};

/** Semantic tone hues. */
export const TONE_CLASSES: Record<ToneKey, HueClasses> = {
  success: { badge: "border-tone-success-border bg-tone-success-bg text-tone-success-fg", text: "text-tone-success-fg", dot: "bg-tone-success" },
  warning: { badge: "border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg", text: "text-tone-warning-fg", dot: "bg-tone-warning" },
  danger: { badge: "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg", text: "text-tone-danger-fg", dot: "bg-tone-danger" },
  info: { badge: "border-tone-info-border bg-tone-info-bg text-tone-info-fg", text: "text-tone-info-fg", dot: "bg-tone-info" },
  neutral: { badge: "border-tone-neutral-border bg-tone-neutral-bg text-tone-neutral-fg", text: "text-tone-neutral-fg", dot: "bg-tone-neutral" },
};

/** Role slot hues, indexed by slot - 1. */
export const ROLE_CLASSES: readonly HueClasses[] = [
  { badge: "border-role-1-border bg-role-1-bg text-role-1-fg", text: "text-role-1-fg", dot: "bg-role-1" },
  { badge: "border-role-2-border bg-role-2-bg text-role-2-fg", text: "text-role-2-fg", dot: "bg-role-2" },
  { badge: "border-role-3-border bg-role-3-bg text-role-3-fg", text: "text-role-3-fg", dot: "bg-role-3" },
  { badge: "border-role-4-border bg-role-4-bg text-role-4-fg", text: "text-role-4-fg", dot: "bg-role-4" },
  { badge: "border-role-5-border bg-role-5-bg text-role-5-fg", text: "text-role-5-fg", dot: "bg-role-5" },
  { badge: "border-role-6-border bg-role-6-bg text-role-6-fg", text: "text-role-6-fg", dot: "bg-role-6" },
  { badge: "border-role-7-border bg-role-7-bg text-role-7-fg", text: "text-role-7-fg", dot: "bg-role-7" },
  { badge: "border-role-8-border bg-role-8-bg text-role-8-fg", text: "text-role-8-fg", dot: "bg-role-8" },
  { badge: "border-role-9-border bg-role-9-bg text-role-9-fg", text: "text-role-9-fg", dot: "bg-role-9" },
  { badge: "border-role-10-border bg-role-10-bg text-role-10-fg", text: "text-role-10-fg", dot: "bg-role-10" },
  { badge: "border-role-11-border bg-role-11-bg text-role-11-fg", text: "text-role-11-fg", dot: "bg-role-11" },
  { badge: "border-role-12-border bg-role-12-bg text-role-12-fg", text: "text-role-12-fg", dot: "bg-role-12" },
  { badge: "border-role-13-border bg-role-13-bg text-role-13-fg", text: "text-role-13-fg", dot: "bg-role-13" },
];

/** Non-preset agent hues (custom + external): outline-only badges (border + text, no tint) from a palette disjoint from role/family/tone hues. */
export const EXT_CLASSES: readonly HueClasses[] = [
  { badge: "border-ext-1 text-ext-1-fg", text: "text-ext-1-fg", dot: "bg-ext-1" },
  { badge: "border-ext-2 text-ext-2-fg", text: "text-ext-2-fg", dot: "bg-ext-2" },
  { badge: "border-ext-3 text-ext-3-fg", text: "text-ext-3-fg", dot: "bg-ext-3" },
  { badge: "border-ext-4 text-ext-4-fg", text: "text-ext-4-fg", dot: "bg-ext-4" },
];

/** Preset role → colour slot; fixed so presets never move (tier order think → work → basic). */
export const PRESET_SLOTS: Readonly<Record<string, RoleSlot>> = {
  manager: 1,
  architect: 2,
  coder: 3,
  reviewer: 4,
  researcher: 5,
  writer: 6,
  steward: 7,
  releaser: 8,
  tester: 9,
  debugger: 10,
  seo: 11,
  toolsmith: 12,
  critic: 13,
};

/** Keys with no role colour: the main thread and generic subagents. */
export const NEUTRAL_ROLES: readonly string[] = ["main", "subagent"];

/** 32-bit FNV-1a hash of a string (UTF-16 code units); stable across sessions and pages. */
export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Resolved role colour: preset `slot`, or `ext` (1-based) for non-preset agents, which render outline-only; both null for neutral roles. */
export interface RoleColor {
  slot: RoleSlot | null;
  ext: number | null;
  custom: boolean;
}

/** Colour for a role name: neutral for main/subagent, fixed slot for presets, `fnv1a32 % EXT_CLASSES.length + 1` (outline) for the rest. */
export function roleColor(name: string, roles?: readonly RoleMeta[]): RoleColor {
  if (NEUTRAL_ROLES.includes(name)) return { slot: null, ext: null, custom: false };
  const source = roles?.find((r) => r.name === name)?.source;
  const preset = Object.hasOwn(PRESET_SLOTS, name) ? PRESET_SLOTS[name] : undefined;
  if (preset && source !== "custom") return { slot: preset, ext: null, custom: false };
  return { slot: null, ext: (fnv1a32(name) % EXT_CLASSES.length) + 1, custom: true };
}
