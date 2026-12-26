import type { AgentRow, AgentUseRow } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { agentTableOptions } from "@/lib/agents.table.ts";
import { claudeHref } from "@/lib/claude.params.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runClientTable } from "@/lib/table.client.ts";
import type { TableState } from "@/lib/table.query.ts";
import { fmtModel } from "@/lib/format.ts";
import { BUILTIN_AGENT_INFO } from "../../roles/roles.builtins.ts";
import type { SmartSettings } from "../../config/config.smart.ts";
import type { Tier } from "../../config/config.store.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    team: "My team", teamNoun: "agents on your team", teamAbout: "Agents on a team: Default or a division.",
    available: "Available", availableNoun: "agents you can hire or add", availableAbout: "Installed but on no team, plus Claude Code built-ins and plugin or project agents. Add one to a team to hire it.",
    usage: "Usage", usageNoun: "roles", usageAbout: "Spend and usage by agent role and model.",
    hired: (from: string) => `Hired from ${from}`, hiredBy: (market: string, author: string) => `Hired from ${market} (${author})`, fromFile: "From a file",
    yours: "Yours", plugin: (name: string) => `Plugin: ${name}`, project: (name: string) => `Project: ${name}`, unknownOwner: "Owner unknown",
    noBuiltinText: "No description from Claude Code", noFileText: "No description in its file",
    always: (model: string) => `Always ${model}`, tierModel: (model: string, tier: string) => `${model}, the model of the ${tier} tier`,
    modelUnknown: "Not known, its file was not found", sameModel: "Same model as the session that starts it",
    status: { Active: "Active", Off: "Off", Unknown: "Unknown" },
    offHere: "turned off in claude-manager", offSettings: "blocked in your Claude Code settings", offMissing: "its file is not installed, run claude-manager install",
    noPlugin: "seen in usage, but its plugin is not enabled in your user settings", noFile: "seen in usage, but no file was found",
    answer: (yes: boolean, why: string) => `${yes ? "yes" : "no"}, because ${why}.`,
    isBuiltin: "it is part of Claude Code", ofPlugin: (name: string) => `the plugin ${name} owns it`, ofProject: (name: string) => `it belongs to the repository ${name}`,
    ownFile: "it is your own file, made outside claude-manager. Change the file directly", lostFile: "its file was not found", readOnly: "the dashboard is read-only",
    editHired: "it is your hired copy. Edits mark it as edited, and an update from the market then asks Keep mine or Take update",
    madeByYou: "you made it", editPreset: "it is a claude-manager preset and keeps your changes", keepPreset: "it ships with claude-manager. Turn it off instead", fire: "firing it removes your hired copy",
    openPlugin: "Open in plugin", openProject: "Open in project",
    routed: (routing: string, model: string, tier: string) => `In manager sessions, ${routing} routing runs it on ${model} (the ${tier} tier), not the session's model. Change it on the Budget page.`,
  },
  {
    team: "My team", teamNoun: "agent di tim Anda", teamAbout: "Agent yang ada di tim: Default atau sebuah divisi.",
    available: "Available", availableNoun: "agent yang bisa Anda rekrut atau tambahkan", availableAbout: "Terpasang tapi belum di tim mana pun, ditambah bawaan Claude Code serta agent dari plugin atau proyek. Tambahkan ke tim untuk merekrutnya.",
    usage: "Usage", usageNoun: "peran", usageAbout: "Biaya dan pemakaian per peran agent dan model.",
    hired: (from) => `Direkrut dari ${from}`, hiredBy: (market, author) => `Direkrut dari ${market} (${author})`, fromFile: "Dari sebuah file",
    yours: "Milik Anda", plugin: (name) => `Plugin: ${name}`, project: (name) => `Proyek: ${name}`, unknownOwner: "Pemilik tidak diketahui",
    noBuiltinText: "Claude Code tidak memberi deskripsi", noFileText: "Filenya tidak punya deskripsi",
    always: (model) => `Selalu ${model}`, tierModel: (model, tier) => `${model}, model tier ${tier}`,
    modelUnknown: "Tidak diketahui, filenya tidak ditemukan", sameModel: "Sama dengan model sesi yang menjalankannya",
    status: { Active: "Aktif", Off: "Mati", Unknown: "Tidak diketahui" },
    offHere: "dimatikan di claude-manager", offSettings: "diblokir di pengaturan Claude Code Anda", offMissing: "filenya belum terpasang, jalankan claude-manager install",
    noPlugin: "tercatat di pemakaian, tapi pluginnya tidak aktif di pengaturan pengguna Anda", noFile: "tercatat di pemakaian, tapi filenya tidak ditemukan",
    answer: (yes, why) => `${yes ? "ya" : "tidak"}, karena ${why}.`,
    isBuiltin: "ini bagian dari Claude Code", ofPlugin: (name) => `pemiliknya plugin ${name}`, ofProject: (name) => `ini milik repositori ${name}`,
    ownFile: "ini file Anda sendiri, dibuat di luar claude-manager. Ubah langsung filenya", lostFile: "filenya tidak ditemukan", readOnly: "dashboard hanya bisa dibaca",
    editHired: "ini salinan rekrutan Anda. Perubahan menandainya sudah diubah, lalu pembaruan dari market akan menanyakan Pertahankan milik saya atau Ambil pembaruan",
    madeByYou: "Anda yang membuatnya", editPreset: "ini preset claude-manager dan perubahan Anda tetap disimpan", keepPreset: "ini bawaan claude-manager. Matikan saja", fire: "memberhentikannya menghapus salinan rekrutan Anda",
    openPlugin: "Buka di plugin", openProject: "Buka di proyek",
    routed: (routing, model, tier) => `Di sesi manager, routing ${routing} menjalankannya dengan ${model} (tier ${tier}), bukan model sesi. Ubah di halaman Budget.`,
  },
);

/** Tabs of the Agents page: agents on a team, agents you could add to one, and usage by role and model. The texts are read while drawing. */
export const AGENT_TABS = [
  { id: "team", get label() { return SAY().team; }, get noun() { return SAY().teamNoun; }, get about() { return SAY().teamAbout; } },
  { id: "available", get label() { return SAY().available; }, get noun() { return SAY().availableNoun; }, get about() { return SAY().availableAbout; } },
  { id: "usage", get label() { return SAY().usage; }, get noun() { return SAY().usageNoun; }, get about() { return SAY().usageAbout; } },
] as const;
export type AgentTab = (typeof AGENT_TABS)[number]["id"];
/** Tab ids of older links, now inside Available. */
const OLD_TABS = new Set(["builtin", "plugins"]);

/** Names on a team: every division's roster (Default included) plus each division's manager role. */
export const teamNames = (divisions: readonly Pick<DivisionView, "roster" | "manager">[]): ReadonlySet<string> =>
  new Set(divisions.flatMap((d) => [d.manager, ...d.roster]));

/** An agent on a team is in My team; everything else (installed but unassigned, built-ins, plugin and project agents) is Available. */
export const agentTab = (r: Pick<AgentRow, "name">, onTeam: ReadonlySet<string>): Exclude<AgentTab, "usage"> =>
  onTeam.has(r.name) ? "team" : "available";

/** Rows of a tab. Available drops originals already hired (their copy shows instead) and, unless privacy mode is known off, external rows. */
export const tabRows = (items: readonly AgentRow[], tab: Exclude<AgentTab, "usage">, onTeam: ReadonlySet<string>, hiredAs: ReadonlyMap<string, string>, privacy: boolean | undefined): AgentRow[] =>
  items.filter((r) => agentTab(r, onTeam) === tab && (tab === "team" || (!hiredAs.has(r.name) && (privacy === false || r.kind !== "external"))));

/** Pool agents (presets, yours, hired) on a team or not: the manager header and tier lanes show these, never built-ins or loose files. */
export const poolRows = (items: readonly AgentRow[]): AgentRow[] => items.filter((r) => r.kind !== "external");

/** The open tab: `?tab=` (old Built-in and Plugins links open Available), else the first tab an old filter or search link matches, else My team. */
export function openTab(params: URLSearchParams, rows: AgentRow[], state: TableState, onTeam: ReadonlySet<string>): AgentTab {
  if (OLD_TABS.has(params.get("tab") ?? "")) return "available";
  const named = AGENT_TABS.find((t) => t.id === params.get("tab"));
  if (named) return named.id;
  if (!state.q && !Object.values(state.filters).some((f) => f.length)) return "team";
  const hits = new Set(runClientTable(rows, state, agentTableOptions).filtered.map((r) => agentTab(r, onTeam)));
  return AGENT_TABS.find((t) => t.id !== "usage" && hits.has(t.id))?.id ?? "team";
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** How the team stands: its size, how many worked in the last 7 days, and who cost the most in the usage window (if anyone cost anything). */
export function teamFacts(rows: readonly AgentRow[], now: number) {
  const top = rows.reduce<AgentRow | undefined>((best, r) => (r.usage.cost_usd > (best?.usage.cost_usd ?? 0) ? r : best), undefined);
  return { total: rows.length, week: rows.filter((r) => r.usage.last_ts && now - Date.parse(r.usage.last_ts) < WEEK_MS).length, top };
}

/** Count, requests and cost of one tab's agents; tabs are never added together. */
export const tabTotals = (rows: readonly AgentRow[]) => ({
  count: rows.length,
  requests: rows.reduce((n, r) => n + r.usage.requests, 0),
  cost: rows.reduce((n, r) => n + r.usage.cost_usd, 0),
  unpriced: rows.reduce((n, r) => n + r.usage.unpriced, 0),
});

type Owned = Pick<AgentRow, "name" | "kind" | "source" | "origin"> & Partial<Pick<AgentRow, "hired_from">>;
/** Market and author of a market-hired copy (ref `<market>/<author>/<name>`); null for anything else. */
const marketHire = (r: Owned): { market: string; author: string } | null => {
  const h = r.hired_from;
  if (h?.source !== "market") return null;
  const parts = h.ref.split("/");
  return { market: parts[0]!, author: parts.at(-2) ?? parts[0]! };
};
const pluginOf = (r: Owned) => r.origin?.plugin ?? r.name.split(":")[0]!;

/** Who the agent belongs to, as its badge says it. */
export function ownerLabel(r: Owned): string {
  const t = SAY();
  const hire = marketHire(r);
  if (hire) return t.hiredBy(hire.market, hire.author);
  if (r.kind === "preset") return "claude-manager";
  if (r.kind === "custom") return t.yours;
  if (r.source === "builtin") return "Claude Code";
  if (r.source === "plugin") return t.plugin(pluginOf(r));
  if (r.source === "file") return r.origin?.project ? t.project(r.origin.project) : t.yours;
  return t.unknownOwner;
}

/** What the agent is for; never blank. */
export function purposeText(r: Pick<AgentRow, "description" | "source">): string {
  if (r.description) return r.description;
  return r.source === "builtin" || r.source === "unknown" ? SAY().noBuiltinText : SAY().noFileText;
}

/** The model in plain words. */
export function modelText(r: Pick<AgentRow, "pin" | "tier" | "alias" | "model_id" | "source" | "origin">): string {
  const t = SAY();
  if (r.pin) return t.always(fmtModel(r.model_id ?? r.pin));
  if (r.tier) return t.tierModel(r.model_id ? fmtModel(r.model_id) : String(r.alias), r.tier);
  if ((r.source === "plugin" || r.source === "unknown") && !r.origin) return t.modelUnknown;
  return !r.alias || r.alias === "inherit" ? t.sameModel : t.always(r.alias);
}

type StatusWord = "Active" | "Off" | "Unknown";
/** The shown name of `statusText().word`, which stays English because callers compare it. */
export const statusLabel = (word: StatusWord): string => SAY().status[word];

/** Active, Off or Unknown, with why when it is not plainly active. */
export function statusText(r: Pick<AgentRow, "kind" | "source" | "status" | "denied" | "scopes" | "origin">): { word: StatusWord; why: string | null } {
  const t = SAY();
  if (r.status === "disabled") return { word: "Off", why: t.offHere };
  if (r.denied) return { word: "Off", why: t.offSettings };
  if (r.kind !== "external" && !r.scopes.some((s) => s.state !== "missing")) return { word: "Off", why: t.offMissing };
  if (r.source === "plugin" && !r.origin) return { word: "Unknown", why: t.noPlugin };
  if (r.source === "unknown") return { word: "Unknown", why: t.noFile };
  return { word: "Active", why: null };
}

const STATUS_KEY = { Active: "enabled", Off: "disabled", Unknown: "unknown" } as const;
/** Status filter value of a row: the badge's word, so the filter, its counts and the cards cannot disagree. */
export const statusKey = (r: Parameters<typeof statusText>[0]) => STATUS_KEY[statusText(r).word];

/** The filter option for rows whose badge says Unknown, in the badge's word. */
export const unknownStatusLabel = (): string => statusLabel("Unknown");

export interface Answer { yes: boolean; why: string }
/** "no, because it is part of Claude Code." */
export const answerText = (a: Answer): string => SAY().answer(a.yes, a.why);
/** Why an agent claude-manager does not manage can't be changed here. */
function foreign(r: Owned): string {
  const t = SAY();
  if (r.source === "builtin") return t.isBuiltin;
  if (r.source === "plugin") return t.ofPlugin(pluginOf(r));
  if (r.source === "file") return r.origin?.project ? t.ofProject(r.origin.project) : t.ownFile;
  return t.lostFile;
}
/** Hex digits of a sha256 shown in the UI. */
const SHORT_SHA = 12;

/** "Edit: yes/no, because ...". */
export function editAnswer(r: Owned, write: boolean): Answer {
  const t = SAY();
  if (r.kind === "external") return { yes: false, why: foreign(r) };
  if (!write) return { yes: false, why: t.readOnly };
  if (marketHire(r)) return { yes: true, why: t.editHired };
  return { yes: true, why: r.kind === "custom" ? t.madeByYou : t.editPreset };
}

/** "Delete: yes/no, because ...". */
export function deleteAnswer(r: Owned, write: boolean): Answer {
  const t = SAY();
  if (r.kind === "external") return { yes: false, why: foreign(r) };
  if (r.kind === "preset") return { yes: false, why: t.keepPreset };
  if (marketHire(r)) return write ? { yes: true, why: t.fire } : { yes: false, why: t.readOnly };
  return write ? { yes: true, why: t.madeByYou } : { yes: false, why: t.readOnly };
}

/** Where to change a plugin's or project's agent; null when no page can open it. */
export function ownerLink(r: Owned): { label: string; href: string } | null {
  if (r.kind !== "external") return null;
  if (r.source === "plugin") return { label: SAY().openPlugin, href: claudeHref("plugins", undefined, pluginOf(r)) };
  return r.source === "file" && r.origin?.project ? { label: SAY().openProject, href: hashHref("/projects", { q: r.origin.project }) } : null;
}

/** A `.agent` file has no path or market: "agent-file:<name>" only tells claude-manager's copies apart (AGENT_FILE_REF in agents.upstream.ts, which the page cannot import). */
const fromAgentFile = (h: NonNullable<AgentRow["hired_from"]>) => h.source === "file" && h.ref.startsWith("agent-file:");

/** What a hired agent was copied from: the plugin of a `plugin:agent` ref, the file name of a file ref, the market ref. */
export function hiredSource(h: NonNullable<AgentRow["hired_from"]>): string {
  return h.source === "plugin" ? h.ref.split(":")[0]! : h.source === "file" ? h.ref.split("/").at(-1)!.replace(/\.md$/, "") : h.ref;
}

/** "Hired from acme" for a hired agent, "From a file" for a `.agent` file; null when it was not hired. */
export function hiredLabel(r: Pick<AgentRow, "hired_from">): string | null {
  const h = r.hired_from;
  if (!h) return null;
  return fromAgentFile(h) ? SAY().fromFile : SAY().hired(hiredSource(h));
}

/** "Hired from acme · v1.2.0 · sha256 1a2b3c4d5e6f" for the detail page: source, pinned version (market) and the short hash of what was copied; null when not hired. */
export function hiredDetail(r: Pick<AgentRow, "hired_from">): string | null {
  const label = hiredLabel(r);
  if (!label) return null;
  const { version, sha256 } = r.hired_from!;
  return [label, version && `v${version}`, sha256 && `sha256 ${sha256.slice(0, SHORT_SHA)}`].filter(Boolean).join(" · ");
}

/** Original name → name of its hired copy, so the plugin or project row can say "Hired as <name>". */
export function hiredAsMap(rows: readonly AgentRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const copy of rows) {
    const h = copy.hired_from;
    if (!h || h.source === "market") continue;
    const original = rows.find((r) => r.kind === "external" && (h.source === "plugin" ? r.name === h.ref : r.origin?.path === h.ref));
    if (original) out.set(original.name, copy.name);
  }
  return out;
}

/** Agents that fit side by side. */
export const MAX_COMPARE = 3;
/** Names in `?compare=a,b,c`: distinct, at most MAX_COMPARE. */
export const parseCompare = (params: URLSearchParams): string[] =>
  [...new Set(params.getAll("compare").flatMap((v) => v.split(",")).filter(Boolean))].slice(0, MAX_COMPARE);
/** `names` with `name` added or removed; a fourth is ignored. */
export const toggleCompare = (names: readonly string[], name: string): string[] =>
  names.includes(name) ? names.filter((n) => n !== name) : names.length < MAX_COMPARE ? [...names, name] : [...names];

/** Uses per agent, newest first as the API sends them. */
export function usesByAgent(items: readonly AgentUseRow[]): Map<string, AgentUseRow[]> {
  const out = new Map<string, AgentUseRow[]>();
  for (const u of items) out.set(u.agent, [...(out.get(u.agent) ?? []), u]);
  return out;
}

/** One line when routing changes a built-in agent's model in manager sessions (mirrors spawnModel in src/mod/register.js); null otherwise. */
export function routedText(r: Pick<AgentRow, "name" | "source" | "kind">, routing: SmartSettings["routing"] | undefined, tiers: Record<Tier, string> | undefined): string | null {
  const tier = r.kind === "external" && r.source === "builtin" ? BUILTIN_AGENT_INFO[r.name]?.managerRoute : undefined;
  if (!tier || !routing || routing === "off" || !tiers?.[tier]) return null;
  return SAY().routed(routing, fmtModel(tiers[tier]), tier);
}
