// What claude-manager can do, in the owner's words: one entry per feature with its Indonesian and English vocabulary, the
// exact command, the CLI commands and sidebar pages it covers, and one map line that reads the machine's state. The map
// (features.map.ts), `guide "<owner words>"` and test/features.map.test.ts all read this table, so a feature is written once.
// Command text sits in backticks as `claude-manager …` so guide.examples.test.ts runs it through the real parser.

import { DESKTOP_NAME } from "../desktop/desktop.name.ts";

/** What the probes found on this machine; null where a probe could not tell. */
export interface FeatureState {
  role: "laptop" | "node";
  telegram: "linked" | "not linked" | "unknown";
  /** Names in nodes.db; [] when none was ever added. */
  machines: string[] | null;
  profiles: string[] | null;
  /** "asleep until HH:MM" or "awake"; null when unknown. */
  sleep: string | null;
}

/** Nothing probed: the static line of every feature. */
export const UNKNOWN_STATE: FeatureState = { role: "laptop", telegram: "unknown", machines: null, profiles: null, sleep: null };

export interface Feature {
  id: string;
  /** What the owner says (Indonesian and English), lower case; the longest match routes. */
  words: string[];
  /** CLI commands (commands.registry.ts) this feature covers. */
  commands: string[];
  /** Sidebar pages (web/lib/shell.routes.ts) this feature covers. */
  pages: string[];
  /** The map line: the command and, from `s`, what is true here now. */
  line: (s: FeatureState) => string;
}

const list = (names: string[] | null, none: string): string => (names === null ? "unknown" : names.length ? names.join(", ") : none);

const MACHINES_NODE = "This machine is a node: `claude-manager nodes ask --title \"<t>\" --body \"<text>\"` asks the laptop manager; `claude-manager nodes report --kind done --title \"<t>\"` reports.";

export const FEATURES: Feature[] = [
  { id: "browser", words: ["browser", "buka browser", "chrome", "peramban", "login web", "web page", "halaman web", "website", "browser qc", "cek tampilan", "periksa tampilan", "qc ui", "qc ux"], commands: ["browser"], pages: ["/browser"],
    line: (s) => `Browser: \`claude-manager browser open <url> --profile <profile> --task "<why>"\`, then \`wait --text <text>\`, don't repeat. Looks: \`browser qc <url>\`. Profiles: ${list(s.profiles, "none yet")}.` },
  { id: "desktop", words: ["desktop", "mouse", "keyboard", "layar mac", "screen of this mac", "kendali mac", "control the mac", "hands-free", "hands free", "free hand", "freehand", "bebas tangan"], commands: ["desktop"], pages: ["/desktop"],
    line: () => `${DESKTOP_NAME} (mouse & keyboard): \`claude-manager desktop see\`, \`do\`.` },
  { id: "telegram", words: ["telegram", "kirim ke telegram", "kirim telegram", "riwayat telegram", "test telegram", "send telegram", "tg"], commands: ["telegram"], pages: [],
    line: (s) => s.role === "node" ? "Telegram (on a node): `claude-manager nodes report --kind done --title \"<t>\" --telegram \"<text>\"`."
      : s.telegram === "linked" ? "Telegram: linked. `claude-manager telegram send --text \"<text>\"`; `claude-manager telegram photo <path>` for a screenshot, `telegram video <path>` for a `browser record` clip (save it in ~/.claude-manager/screenshots, a browser shot or a project folder)."
        : `Telegram: ${s.telegram}; the owner links it in Settings › Telegram, then \`claude-manager telegram send --text "<text>"\`.` },
  { id: "nodes", words: ["remote", "remotes", "node", "nodes", "mesin lain", "mesin", "server", "laptop", "office", "noc-1", "ssh", "tunnel", "port forward", "forward port", "machine"], commands: ["nodes", "remotes"], pages: ["/remotes"],
    line: (s) => s.role === "node" ? MACHINES_NODE
      : `Own machines (nodes): \`claude-manager nodes list\`; \`claude-manager nodes send <name> <managerId> --text "<task>"\`; \`claude-manager remotes forward add <remote> <local>:<remote-port>\` (+ list|edit|pause). ${s.machines === null ? "Registered: unknown." : s.machines.length ? `Registered: ${s.machines.join(", ")}.` : "None registered: the owner adds one with `claude-manager nodes add <name> --ssh <addr>`."} Never ssh or git remote.` },
  { id: "peers", words: ["peer", "peers", "contact", "contacts", "kontak", "chat manager lain", "manager orang lain", "perangkat teman", "call", "hubungi", "invite", "undang", "link device", "inbox", "kotak masuk"], commands: ["peers"], pages: ["/inbox"],
    line: () => "Linked devices:`claude-manager peers list`; `peers call <manager>`; `peers invite` (owner only); reply: peer_send." },
  { id: "sleep", words: ["tidur", "sleep", "owner tidur", "mode tidur", "sleep mode", "malam"], commands: ["sleep"], pages: [],
    line: (s) => `Sleep: \`claude-manager sleep on --for 8h --reason "<why>"\` (max 24 h), \`sleep off\`. Now: ${s.sleep ?? "unknown"}.` },
  { id: "workspace", words: ["workspace", "chat", "ruang kerja", "obrolan", "home", "beranda", "central"], commands: [], pages: ["/workspace", "/central", "/requests"],
    line: () => "Chat: `claude-manager open workspace|central`." },
  { id: "tasks", words: ["task", "tugas", "pekerjaan", "worker", "pekerja", "manager", "manajer", "progress"], commands: ["managers", "workers", "tasks", "rethink"], pages: ["/managers", "/live", "/managers/work", "/tasks"],
    line: () => "Tasks: `claude-manager open work`; `claude-manager managers list`." },
  { id: "usage", words: ["biaya", "cost", "costs", "token", "tokens", "usage", "pemakaian", "pengeluaran", "tagihan", "spend", "budget", "anggaran"], commands: ["usage", "stats", "sessions", "projects", "budget"], pages: ["/analytics", "/projects", "/sessions"],
    line: () => "Cost, tokens: `claude-manager usage --since 7d`." },
  { id: "reminders", words: ["ingatkan", "pengingat", "reminder", "remind", "remind me"], commands: ["remind"], pages: ["/reminders"],
    line: () => "Reminders: `claude-manager remind add \"<text>\" --at \"tomorrow 9am\"`." },
  { id: "notes", words: ["catat", "catatan", "tulis", "note", "notes", "knowledge", "pengetahuan"], commands: ["notes"], pages: ["/notes"],
    line: () => "Notes (catat = brain+copy): `claude-manager app change notes.create --title \"<t>\"`." },
  { id: "brain", words: ["brain", "ingat ini", "otak"], commands: ["brain", "lessons"], pages: ["/memory"],
    line: () => "Brain: `claude-manager brain add \"<text>\"`." },
  { id: "secrets", words: ["password", "sandi", "kata sandi", "secret", "rahasia", "api key", "kunci"], commands: ["secret"], pages: [],
    line: () => "Secrets: owner runs `secret set`; you `claude-manager secret exec <name> -- <cmd>`." },
  { id: "jobs", words: ["jadwal", "tiap pagi", "setiap hari", "otomatis", "jobs", "job", "schedule", "every morning", "cron"], commands: ["jobs"], pages: ["/jobs"],
    line: () => "Schedules: `claude-manager jobs add <agent> --at 08:00 --brief \"<text>\"`." },
  { id: "market", words: ["market", "hire", "sewa agen", "agen baru", "new agent", "marketplace"], commands: ["market"], pages: ["/market"],
    line: () => "Hire agents: `claude-manager market search <query>`." },
  { id: "divisions", words: ["divisi", "division", "pindah divisi", "switch division", "tim"], commands: ["divisions"], pages: ["/divisions"],
    line: () => "Divisions: `claude-manager divisions list`; switch: manager_switch_division tool." },
  { id: "agents", words: ["agen", "agent", "role", "peran", "seo", "coder", "reviewer", "tools", "alat"], commands: ["agents", "roles", "hire", "fire", "tools"], pages: ["/agents", "/faces", "/tools"],
    line: () => "Agents: `claude-manager agents list`; SEO is the Agent tool, subagent_type seo." },
  { id: "update", words: ["update", "perbarui", "versi", "version", "rilis", "release", "deploy", "doctor", "periksa", "service", "layanan", "apa yang baru", "whats new"], commands: ["doctor", "update", "service", "whatsnew"], pages: ["/whatsnew"],
    line: () => "Health, version: `claude-manager doctor`. Update/release: owner's order only." },
  { id: "memory", words: ["ram", "memori", "memory", "lemot", "lambat", "aplikasi boros", "tutup aplikasi", "slow", "close apps", "swap"], commands: ["machine"], pages: ["/machine"],
    line: () => "Slow Mac, RAM: `claude-manager machine apps` only lists idle apps." },
  { id: "devices", words: ["hp", "phone", "ponsel", "pairing", "pasangkan", "device", "perangkat", "qr"], commands: ["devices"], pages: [],
    line: () => "Phone: `claude-manager devices pair`." },
  { id: "dashboard", words: ["dashboard", "dasbor", "buka halaman", "halaman", "alamat", "address", "url", "buka", "settings", "pengaturan"], commands: ["dashboard", "open", "show", "drive"], pages: ["/settings"],
    line: () => "Dashboard URL: `claude-manager open --print`." },
];

const owner = "owner's own setup or maintenance, not something to offer";
const prompt = "covered by the manager prompt";
const exempt = (why: string, keys: string[]): [string, string][] => keys.map((k) => [k, why]);

/** CLI commands and pages with no feature line, each with why; the coverage test fails on a name in neither table. */
export const NOT_FEATURES: Record<string, string> = Object.fromEntries([
  ...exempt(owner, ["install", "uninstall", "setup", "tier", "connection", "statusline", "sounds", "config", "privacy", "preset", "claude", "storage", "housekeep", "sync", "eval", "feedback", "supervise", "host", "test", "verify", "export"]),
  ...exempt(prompt, ["protect", "policy", "orders", "decisions", "grant", "run", "attach", "switch", "app", "guide", "/logs", "speak"]),
]);

/** True when `word` stands alone in `text` (a whole word or phrase, so "ram" is not in "program"). */
const hasWord = (text: string, word: string): boolean => new RegExp(`(?:^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[^a-z0-9]|$)`).test(text);

/** The feature whose owner word is the longest match in `phrase`; machine names count as words of `nodes`. Undefined when none. */
export function routeOf(phrase: string, machines: readonly string[] = []): Feature | undefined {
  const text = phrase.toLowerCase();
  let best: { feature: Feature; length: number } | undefined;
  for (const feature of FEATURES) {
    const words = feature.id === "nodes" ? [...feature.words, ...machines.map((m) => m.toLowerCase())] : feature.words;
    for (const w of words) if (hasWord(text, w) && (!best || w.length > best.length)) best = { feature, length: w.length };
  }
  return best?.feature;
}
