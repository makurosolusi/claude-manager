import { MODEL_ID_RE, TIER_ALIAS_MAP } from "../../roles/model.ids.ts";
import type { Tier } from "../../config/config.store.ts";
import type { AgentDetail, AgentInput, AgentPatch, AgentKind, ResetField } from "../../server/agents.types.ts";
import type { ChainInput } from "./agents.table.ts";
import { words } from "../../lang/lang.ts";

/** Max description length (server rule, spec 3.1). */
export const DESCRIPTION_MAX = 1000;
/** Max system prompt length (server rule, spec 3.1). */
export const PROMPT_MAX = 20000;
/** Fraction of PROMPT_MAX at which the counter turns to a warning tone. */
export const PROMPT_WARN_RATIO = 0.9;
/** Claude Code `effort` levels, lowest to highest (mirrors ROLE_EFFORTS in config.roles.ts, which the web bundle cannot import). */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** Max tools in "only these" mode. */
export const TOOLS_MAX = 64;

const NAME_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** Valid MCP tool entry: `mcp__server` or `mcp__server__tool` (tool may be `*`). */
export const MCP_RE = /^mcp__[\w-]+(__[\w*-]+)?$/;
const TIER_ALIAS: Record<Tier, string> = TIER_ALIAS_MAP;

export type ModelMode = "tier" | "pin" | "default";
export type ToolsMode = "all" | "only";
export interface FormState {
  name: string;
  description: string;
  modelMode: ModelMode;
  /** Tier name (mode tier) or model alias/ID (mode pin); ignored for default. */
  modelValue: string;
  toolsMode: ToolsMode;
  tools: string[];
  mcp: string[];
  /** Blocked tools (disallowed_tools); applies in "all" mode. */
  blocked: string[];
  prompt: string;
  /** One of EFFORTS, or "" = inherits the session level. */
  effort: string;
  /** Presets only. */
  enabled: boolean;
  /** Chosen face `bot:<id>:<colour>`, or "" = the role's own bot. */
  icon: string;
  /** Skill folder names a custom agent preloads (the CLI's `--skills a,b`); [] = none. */
  skills: string[];
}
export type FormErrors = Partial<Record<"name" | "description" | "model" | "tools" | "mcp" | "blocked" | "prompt", string>>;
/** Form fields that can carry an owner override (the "edited" dot and per-field Reset). */
export type ResettableField = "description" | "prompt" | "model" | "tools" | "blocked" | "effort";
const RESETTABLE: ResettableField[] = ["description", "prompt", "model", "tools", "blocked", "effort"];

/** Blank create form: work tier, all tools. */
export const emptyForm = (): FormState => ({ name: "", description: "", modelMode: "tier", modelValue: "work", toolsMode: "all", tools: [], mcp: [], blocked: [], prompt: "", effort: "", enabled: true, icon: "", skills: [] });

/** Form state for editing an existing agent. */
export function fromDetail(d: AgentDetail): FormState {
  const modelMode: ModelMode = d.pin ? "pin" : d.tier ? "tier" : "default";
  const tools = d.tools ?? [];
  return {
    name: d.name, description: d.description ?? "", modelMode, modelValue: d.pin ?? d.tier ?? "",
    toolsMode: d.tools ? "only" : "all",
    tools: tools.filter((t) => !t.startsWith("mcp__")), mcp: tools.filter((t) => t.startsWith("mcp__")),
    blocked: d.disallowed_tools ?? [], effort: d.effort ?? "",
    // Presets edit their prompt in place (it starts as the default text); customs keep "empty = default prompt".
    prompt: d.kind === "preset" || d.prompt_source !== "default" ? d.prompt ?? "" : "", enabled: d.status === "enabled", icon: d.icon ?? "", skills: d.skills ?? [],
  };
}

/** Form state of the agent's defaults (what Reset returns to); undefined for externals. */
export function fromDefaults(d: AgentDetail): FormState | undefined {
  return d.defaults ? fromDetail({ ...d, ...d.defaults, pin: null, prompt_source: "default" }) : undefined;
}

const same = (a: string[], b: string[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const sortedTools = (s: FormState) => JSON.stringify(toolsOf(s)?.sort() ?? null);

/** True when `field` in `cur` differs from the defaults `base`. Customs only override blocked tools (their own fields have no default). */
export function isCustomized(field: ResettableField, cur: FormState, base: FormState, kind: AgentKind): boolean {
  if (kind !== "preset" && field !== "blocked") return false;
  switch (field) {
    case "description": return cur.description.trim() !== base.description.trim();
    case "prompt": return cur.prompt !== "" && cur.prompt !== base.prompt;
    case "model": return cur.modelMode === "pin" || (cur.modelMode === "tier" && cur.modelValue !== base.modelValue);
    case "tools": return sortedTools(cur) !== sortedTools(base);
    case "blocked": return !same(cur.blocked, base.blocked);
    case "effort": return cur.effort !== base.effort;
  }
}

/** Fields of `cur` that differ from `base`. */
export const customizedOf = (cur: FormState, base: FormState, kind: AgentKind): ResettableField[] => RESETTABLE.filter((f) => isCustomized(f, cur, base, kind));

/** `cur` with `fields` taken from `base` (Reset; every field when omitted). */
export function resetFields(cur: FormState, base: FormState, fields: ResettableField[] = RESETTABLE): FormState {
  const next = { ...cur };
  for (const f of fields) {
    if (f === "description" || f === "prompt") next[f] = base[f];
    if (f === "model") Object.assign(next, { modelMode: base.modelMode, modelValue: base.modelValue });
    if (f === "tools") Object.assign(next, { toolsMode: base.toolsMode, tools: base.tools, mcp: base.mcp });
    if (f === "blocked") next.blocked = base.blocked;
    if (f === "effort") next.effort = base.effort;
  }
  return next;
}

/** Splits on commas and newlines, trims, drops empties and duplicates (first wins). */
export const parseMcpList = (text: string): string[] => [...new Set(text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean))];

const allTools = (s: FormState): string[] => [...new Set([...s.tools, ...s.mcp])];

const SAY = words(
  {
    model: (v: string) => `invalid model id "${v}"`, tier: (v: string) => `invalid tier "${v}"`, presetOnly: "only preset agents can use the default model",
    name: (v: string) => `invalid role name "${v}": use lowercase letters, digits and dashes`, noDescription: "description is required (Claude uses it to pick the agent)",
    longDescription: (max: number) => `description is too long (max ${max} characters)`, mcp: (v: string) => `invalid MCP tool "${v}": use mcp__server or mcp__server__tool`,
    noTools: "select at least one tool, or choose all tools", manyTools: (max: number) => `too many tools (max ${max})`, longPrompt: (max: number) => `prompt is too long (max ${max} characters)`,
  },
  {
    model: (v) => `ID model "${v}" tidak sah: isi alias atau ID model yang benar`, tier: (v) => `Tier "${v}" tidak sah: pilih think, work, atau basic`, presetOnly: "Model bawaan hanya untuk agent preset: pilih tier atau kunci satu model",
    name: (v) => `Nama "${v}" tidak sah: pakai huruf kecil, angka, dan tanda hubung`, noDescription: "Isi deskripsinya (Claude memakainya untuk memilih agent)",
    longDescription: (max) => `Deskripsi terlalu panjang: pendekkan sampai ${max} karakter`, mcp: (v) => `Tool MCP "${v}" tidak sah: tulis mcp__server atau mcp__server__tool`,
    noTools: "Pilih minimal satu tool, atau pilih semua tool", manyTools: (max) => `Tool terlalu banyak: pilih paling banyak ${max}`, longPrompt: (max) => `Prompt terlalu panjang: pendekkan sampai ${max} karakter`,
  },
);

/** Field -> message map mirroring the server rules (spec 3.1); empty when valid. */
export function validate(s: FormState, o: { isCreate: boolean; kind: AgentKind }): FormErrors {
  const e: FormErrors = {};
  const t = SAY();
  if (s.modelMode === "pin" && !MODEL_ID_RE.test(s.modelValue)) e.model = t.model(s.modelValue);
  if (s.modelMode === "tier" && !["think", "work", "basic"].includes(s.modelValue)) e.model = t.tier(s.modelValue);
  if (s.modelMode === "default" && o.kind !== "preset") e.model = t.presetOnly;
  if (o.isCreate && !NAME_RE.test(s.name)) e.name = t.name(s.name);
  const d = s.description.trim();
  if (!d) e.description = t.noDescription;
  else if (d.length > DESCRIPTION_MAX) e.description = t.longDescription(DESCRIPTION_MAX);
  if (s.toolsMode === "only") {
    const bad = s.mcp.find((m) => !MCP_RE.test(m));
    if (bad) e.mcp = t.mcp(bad);
    const n = allTools(s).length;
    if (n === 0) e.tools = t.noTools;
    else if (n > TOOLS_MAX) e.tools = t.manyTools(TOOLS_MAX);
  }
  if (s.prompt.length > PROMPT_MAX) e.prompt = t.longPrompt(PROMPT_MAX);
  return e;
}

const modelOf = (s: FormState): AgentInput["model"] => (s.modelMode === "pin" ? { pin: s.modelValue } : { tier: s.modelValue as Tier });
const toolsOf = (s: FormState): string[] | null => (s.toolsMode === "all" ? null : allTools(s));

/** Create body; an empty prompt is omitted so the server uses its default. */
export function toInput(s: FormState): AgentInput {
  const input: AgentInput = { name: s.name, description: s.description.trim(), model: modelOf(s), tools: toolsOf(s) };
  if (s.prompt) input.prompt = s.prompt;
  if (s.icon) input.icon = s.icon;
  if (s.skills.length) input.skills = s.skills;
  return input;
}

/** PATCH body with only the keys that differ from `a` (the server drops values equal to the default); enabled is presets only. */
export function toPatch(a: FormState, b: FormState, kind: AgentKind): AgentPatch {
  const p: AgentPatch = {};
  if (a.modelMode !== b.modelMode || a.modelValue !== b.modelValue) p.model = b.modelMode === "default" ? { default: true } : modelOf(b);
  if (kind === "preset" && a.enabled !== b.enabled) p.enabled = b.enabled;
  if (a.description.trim() !== b.description.trim()) p.description = b.description.trim();
  if (JSON.stringify(toolsOf(a)) !== JSON.stringify(toolsOf(b))) p.tools = toolsOf(b);
  if (!same(a.blocked, b.blocked)) p.disallowed_tools = b.blocked.length ? b.blocked : null;
  if (a.prompt !== b.prompt) p.prompt = b.prompt;
  if (kind === "custom" && !same(a.skills, b.skills)) p.skills = b.skills.length ? b.skills : null;
  const reset: ResetField[] = [];
  if (a.effort !== b.effort) {
    if (b.effort) p.effort = b.effort;
    else reset.push("effort"); // "" = back to the default level; PATCH has no null for effort
  }
  if (a.icon !== b.icon) {
    if (b.icon) p.icon = b.icon;
    else reset.push("icon"); // "" = back to the role's own bot
  }
  if (reset.length) p.reset = reset;
  return p;
}

/** True when any field differs (tool order and mcp order count as differences only by content). */
export const isDirty = (a: FormState, b: FormState): boolean => JSON.stringify(norm(a)) !== JSON.stringify(norm(b));
const norm = (s: FormState) => ({ ...s, tools: [...s.tools].sort(), mcp: [...s.mcp].sort(), blocked: [...s.blocked].sort(), skills: [...s.skills].sort() });

/** Chain for the ModelChain preview: tier -> alias -> model ID, a pin, or inherit for default. */
export function previewChain(s: FormState, tiers: Record<Tier, string>): ChainInput {
  if (s.modelMode === "tier" && s.modelValue in tiers) {
    const tier = s.modelValue as Tier;
    return { tier, pin: null, alias: TIER_ALIAS[tier], model_id: tiers[tier] };
  }
  if (s.modelMode === "pin" && s.modelValue) return { tier: null, pin: s.modelValue, alias: s.modelValue, model_id: s.modelValue };
  return { tier: null, pin: null, alias: null, model_id: null };
}

/** Field a server 400 message names, else null (show it in the banner). */
export function fieldForError(message: string): keyof FormErrors | null {
  const m = message.toLowerCase();
  if (m.startsWith("disallowed")) return "blocked";
  if (/\bmcp\b/.test(m)) return "mcp";
  if (/^(unknown|too many) tool|\btools?\b/.test(m)) return "tools";
  if (/^(invalid role name|role ".*" already exists)|\bname\b/.test(m)) return "name";
  if (m.startsWith("description")) return "description";
  if (/^(invalid (model|tier)|model)/.test(m)) return "model";
  if (m.startsWith("prompt")) return "prompt";
  return null;
}
