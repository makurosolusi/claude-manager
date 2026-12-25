import {
  ALIAS_VALUES, compareVersions as cmp, LATEST_MODEL, MODEL_ID_MAX, MODEL_ID_RE, modelVersion, type ClaudeModelVersion as ModelVersion,
} from "../../roles/model.ids.ts";
import { FAMILY_LABEL, modelFamily, normalizeModel, type ModelFamily } from "./model.tier.ts";
import { words } from "../../lang/lang.ts";

export { compareVersions, LATEST_MODEL, modelVersion } from "../../roles/model.ids.ts";

/** Tier fields of T-927 step 1: whether the tier follows the newest model, and which model that is now. */
export interface LiveTier { follows_latest?: boolean; latest?: string | null }

/** The model id a tier value stands for: `latest` becomes the newest known id (else the current model). */
export const resolveModel = (value: string, latest: string | null | undefined, current: string): string =>
  value.trim() === LATEST_MODEL ? (latest ?? current) : value;

const GROUP_ORDER: readonly ModelFamily[] = ["opus", "sonnet", "haiku", "fable", "other"];

/** Same normalization as the server's `normalizeModelId` (tiers.catalog.ts): keys of `estimate_30d` and `models[].id`. */
export const normalizeModelId = normalizeModel;

/** True when `id` is a strictly newer version than `current` within the same family. */
export function isNewer(id: string, current: string): boolean {
  const a = modelVersion(id), b = modelVersion(current);
  return !!a && !!b && a.family === b.family && cmp(a, b) > 0;
}

/** Highest model strictly newer than `current` in the same family, or null. */
export function newerInFamily(current: string, models: readonly { id: string }[]): string | null {
  let best: { id: string; v: ModelVersion } | null = null;
  for (const { id } of models) {
    const v = modelVersion(id);
    if (v && isNewer(id, current) && (!best || cmp(v, best.v) > 0)) best = { id, v };
  }
  return best?.id ?? null;
}

const LONG_CONTEXT_RE = /\[1m\]$/i;

/** Newer model hint for `current`: like `newerInFamily`, but keeps a `[1m]` suffix the current model has. */
export function newerSuggestion(current: string, models: readonly { id: string }[]): string | null {
  const id = newerInFamily(current, models);
  return id && LONG_CONTEXT_RE.test(current.trim()) && !LONG_CONTEXT_RE.test(id) ? `${id}[1m]` : id;
}

/** True when `sel` is a valid id that differs from the stored `current` as written (a `[1m]` or date suffix counts). */
export const selectionChanged = (sel: string, current: string): boolean => !validateModelId(sel) && sel.trim() !== current.trim();

export interface FamilyGroup<T> { family: ModelFamily; label: string; items: T[] }

const released = (m: { created_at?: string | null }) => (m.created_at ? Date.parse(m.created_at) || 0 : 0);

/** Non-empty family groups in Opus, Sonnet, Haiku, Fable, Other order; newest first inside each (release date, then version). */
export function groupByFamily<T extends { id: string; created_at?: string | null }>(models: readonly T[]): FamilyGroup<T>[] {
  const byVersion = (a: T, b: T) => {
    const byDate = released(b) - released(a);
    if (byDate) return byDate;
    const va = modelVersion(a.id), vb = modelVersion(b.id);
    if (va && vb) return cmp(vb, va) || b.id.localeCompare(a.id);
    return va ? -1 : vb ? 1 : a.id.localeCompare(b.id);
  };
  return GROUP_ORDER.map((family) => ({
    family,
    label: FAMILY_LABEL[family],
    items: models.filter((m) => modelFamily(m.id) === family).sort(byVersion),
  })).filter((g) => g.items.length > 0);
}

const SAY = words(
  {
    rate: (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`,
    price: (input: string, output: string) => `${input} in · ${output} out / MTok`,
    noPrice: "Price not known yet",
    noList: "Model list not checked yet.",
    builtIn: (failed: string) => `Showing the built-in list${failed ? `; couldn't reach ${failed}` : ""}.`,
    checked: (when: string) => `Checked ${when}`,
    notChecked: "Not checked yet",
    noRoute: "Checking is not available yet.",
    refreshFailed: (why: string) => `Couldn't check for new models. ${why}`,
    idRequired: "model id is required", idAlias: (s: string) => `model must be a full model ID, not the alias "${s}"`, idInvalid: (s: string) => `invalid model id "${s}"`,
    cost: (usd: string) => `${usd} / 30d`,
  },
  {
    rate: (n) => `$${Number.isInteger(n) ? n : n.toFixed(2).replace(".", ",")}`,
    price: (input, output) => `${input} masuk · ${output} keluar / MTok`,
    noPrice: "Harga belum diketahui",
    noList: "List model belum diperiksa.",
    builtIn: (failed) => `Menampilkan list bawaan${failed ? `; tidak bisa menghubungi ${failed}` : ""}.`,
    checked: (when) => `Diperiksa ${when}`,
    notChecked: "Belum diperiksa",
    noRoute: "Pemeriksaan belum tersedia.",
    refreshFailed: (why) => `Tidak bisa memeriksa model baru. ${why}`,
    idRequired: "id model wajib diisi", idAlias: (s) => `model harus berupa ID model lengkap, bukan alias "${s}"`, idInvalid: (s) => `id model "${s}" tidak valid`,
    cost: (usd) => `${usd} / 30 hari`,
  },
);

/** A 30-day cost: "$4 / 30d". */
export const per30d = (usd: string): string => SAY().cost(usd);

/** `$4 in · $20 out / MTok`, or "Price not known yet" when either rate is missing. */
export function fmtPrice(input: number | null, output: number | null): string {
  const t = SAY();
  return input == null || output == null ? t.noPrice : t.price(t.rate(input), t.rate(output));
}

/** True for the alias words Claude Code accepts instead of a model id. */
export const isAliasValue = (v: string) => ALIAS_VALUES.includes(v.trim().toLowerCase());

/** Error text for an invalid tier model, or null when the value is a full pinnable model id or `latest`. */
export function validateModelId(v: string): string | null {
  const s = v.trim();
  if (!s) return SAY().idRequired;
  if (s === LATEST_MODEL) return null;
  if (isAliasValue(s)) return SAY().idAlias(s);
  if (s.length > MODEL_ID_MAX || !MODEL_ID_RE.test(s)) return SAY().idInvalid(s.slice(0, 40));
  return null;
}

/** The live model list's state (TiersResponse.catalog, T-927 step 1). */
export interface CatalogStatus { state: "live" | "stale" | "fallback"; checked_at: string | null; sources: { name: string; ok: boolean }[] }

const SOURCE_LABEL: Record<string, string> = { anthropic: "Anthropic", openrouter: "OpenRouter", openai: "OpenAI", "claude-code": "Claude Code" };
const sourceLabel = (name: string) => SOURCE_LABEL[name.toLowerCase()] ?? name;

/** One plain line about where the model list came from: "Checked 2h ago · Anthropic ✓ OpenRouter ✗", or the built-in list and what failed. */
export function catalogLine(c: CatalogStatus | undefined, now: number, ago: (iso: string, now: number) => string): string {
  const t = SAY();
  if (!c) return t.noList;
  const failed = c.sources.filter((s) => !s.ok).map((s) => sourceLabel(s.name));
  if (c.state === "fallback") return t.builtIn(failed.join(", "));
  const when = c.checked_at ? t.checked(ago(c.checked_at, now)) : t.notChecked;
  const list = c.sources.map((s) => `${sourceLabel(s.name)} ${s.ok ? "✓" : "✗"}`).join(" ");
  return list ? `${when} · ${list}` : when;
}

/** Text for a failed "Check now": a 404 means this server has no refresh route yet. */
export const refreshFailureText = (status: number | undefined, message: string): string =>
  status === 404 ? SAY().noRoute : SAY().refreshFailed(message);
