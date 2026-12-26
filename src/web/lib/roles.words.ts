import { words } from "../../lang/lang.ts";
import { botName } from "./bot.persona.ts";

/** Readable name of a role: Claude Code's own helpers in plain words, everything else by its persona (or the raw name). */
export function roleName(role: string, from: Parameters<typeof botName>[1] = "preset"): string {
  const builtins: Readonly<Record<string, string>> = SAY().builtins;
  return Object.hasOwn(builtins, role) ? builtins[role]! : botName(role, from);
}

/** Texts of the Roles page and its table. */
export const SAY = words({
  ranges: { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days", "90d": "Last 90 days", all: "All time" },
  externalHint: "Claude Code built-in, plugin or ~/.claude/agents agent, not managed by claude-manager",
  kinds: { preset: "Preset", custom: "Custom", external: "External" },
  count: (n: string, one: boolean, noun: "role" | "model") => `${n} ${noun}${one ? "" : "s"}`,
  lead: "Spend and usage by agent role and model. Manage agents on the", agentsPage: "Agents page",
  searchHint: "Search role or model", searchLabel: "Search roles", tier: "Tier", model: "Model", kind: "Kind",
  first: (shown: string, total: string) => `Showing the first ${shown} of ${total} role × model rows.`,
  tableLabel: "Usage by role and model", loadFailed: (why: string) => `Couldn't load roles. ${why}`,
  noun: "roles", empty: "No role usage in this range. Try a longer range.",
  groupBy: "Group usage by", views: { role: "By role", model: "By model", tier: "By tier" },
  collapse: "Collapse all", expand: "Expand all",
  requests: "Requests", req: "Req", uests: "uests", tokens: "Tokens", cacheHit: "Cache hit", rerouted: "Rerouted", cost: "Cost", est: " (est.)", costEst: "Cost (est.)", share: "Share",
  role: "Role", roleModel: "Role / model", modelRole: "Model / role",
  billed: (hint: string, tier: string) => `Configured for ${hint}, billed as ${tier}`,
  openAgent: (role: string) => `Open ${role} on the Agents page`,
  builtins: { main: "Your own chat", fork: "Fork of the chat", "general-purpose": "General helper", Explore: "Code search helper", Plan: "Planning helper", claude: "Claude helper", "statusline-setup": "Status line setup" },
}, {
  ranges: { "24h": "24 jam terakhir", "7d": "7 hari terakhir", "30d": "30 hari terakhir", "90d": "90 hari terakhir", all: "Sepanjang waktu" },
  externalHint: "Agent bawaan Claude Code, plugin, atau ~/.claude/agents. Tidak dikelola claude-manager",
  kinds: { preset: "Preset", custom: "Custom", external: "Eksternal" },
  count: (n: string, _one: boolean, noun: "role" | "model") => `${n} ${noun}`,
  lead: "Biaya dan pemakaian menurut role dan model agent. Kelola agent di", agentsPage: "halaman Agents",
  searchHint: "Cari role atau model", searchLabel: "Cari role", tier: "Tier", model: "Model", kind: "Jenis",
  first: (shown: string, total: string) => `Menampilkan ${shown} pertama dari ${total} baris role × model.`,
  tableLabel: "Pemakaian menurut role dan model", loadFailed: (why: string) => `Gagal memuat role. ${why}`,
  noun: "role", empty: "Belum ada pemakaian role di rentang ini. Coba rentang lebih panjang.",
  groupBy: "Kelompokkan pemakaian", views: { role: "Per role", model: "Per model", tier: "Per tier" },
  collapse: "Tutup semua", expand: "Buka semua",
  requests: "Permintaan", req: "Jumlah", uests: " permintaan",tokens: "Token", cacheHit: "Cache hit", rerouted: "Dialihkan", cost: "Biaya", est: " (perkiraan)", costEst: "Biaya (perkiraan)", share: "Porsi",
  role: "Role", roleModel: "Role / model", modelRole: "Model / role",
  billed: (hint: string, tier: string) => `Diatur untuk ${hint}, ditagih sebagai ${tier}`,
  openAgent: (role: string) => `Buka ${role} di halaman Agents`,
  builtins: { main: "Chat Anda sendiri", fork: "Fork dari chat", "general-purpose": "Helper umum", Explore: "Helper pencari kode", Plan: "Helper perencana", claude: "Helper Claude", "statusline-setup": "Penata status line" },
});
