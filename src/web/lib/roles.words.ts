import { words } from "../../lang/lang.ts";

/** Texts of the Roles page and its table. */
export const SAY = words({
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
}, {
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
});
