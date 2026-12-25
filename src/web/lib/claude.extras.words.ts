// The words of the Hooks, env variable, Plugins, marketplaces, MCP and failover history parts of Settings › Claude Code, in both languages.
import type { ClaudeScope } from "../../server/claude.types.ts";
import { words } from "../../lang/lang.ts";

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

export const HOOK_SAY = words(
  {
    managedTitle: "Safety checks by claude-manager", managedNote: "Kept by claude-manager to check tools before they run and to pause work in sleep mode.",
    ownHooks: "Your own hooks", noMatches: "No matches. Clear the search.",
    events: {
      PreToolUse: "before each tool", PostToolUse: "after each tool", PostToolUseFailure: "after a tool fails", PostToolBatch: "after a batch of tools",
      UserPromptSubmit: "when you send a message", SessionStart: "when a session starts", SessionEnd: "when a session ends",
      Stop: "when Claude finishes a reply", StopFailure: "when a reply fails", SubagentStart: "when a helper agent starts", SubagentStop: "when a helper agent finishes",
      Notification: "when Claude sends a notice", PreCompact: "before the chat is compacted", PostCompact: "after the chat is compacted",
      PermissionRequest: "when Claude asks for permission", Elicitation: "when Claude asks you for input", ElicitationResult: "after you answer Claude's question",
      TeammateIdle: "when a teammate agent goes idle", TaskCompleted: "when a task is done", InstructionsLoaded: "when instructions are loaded",
      ConfigChange: "when settings change", WorktreeCreate: "when a worktree is made", WorktreeRemove: "when a worktree is removed", Setup: "during setup",
    } as Record<string, string>,
    matchers: {
      Read: "file reading", Grep: "file reading", Glob: "file reading", LS: "file reading", NotebookRead: "file reading",
      Edit: "file editing", Write: "file editing", MultiEdit: "file editing", NotebookEdit: "file editing",
      Bash: "shell commands", BashOutput: "shell commands", KillShell: "shell commands", WebFetch: "web", WebSearch: "web",
      Task: "helper agents", Agent: "helper agents", TodoWrite: "to-do list",
      startup: "first starts", resume: "resumed sessions", clear: "after clearing", compact: "after compacting",
    } as Record<string, string>,
    someTools: "some tools", andOthers: (list: string) => `${list} and others`, happens: (event: string) => `when "${event}" happens`,
    only: (when: string, list: string) => `${when}: ${list} only`,
    fromPlugin: (name: string) => `From the ${name} plugin`, fromApp: (app: string) => `From ${app}`,
    pluginPrefix: "From the ",
    safetyCheck: "Safety check", sleepCheck: "Sleep mode check", check: "Check", typeHook: (type: string) => `${type} hook`, yourScript: "Your script",
    scriptOf: (owner: string) => `Script ${owner}`,
    runs: (moment: string) => `Runs ${moment}.`, runsMany: (n: number, two: string) => `Runs at ${n} moments, such as ${two}.`, and: " and ",
    hideCommand: "Hide command", showCommand: "Show command", remove: "Remove", removeAria: (what: string) => `Remove hook: ${what}`,
    addedBy: (app: string) => `Added by ${app}, a program on this computer; you didn't add it here.`,
    groupLabel: (owner: string) => `${owner} hooks`, changeInProtection: "Change in Protection settings", count: (n: number) => plural(n, "hook"),
    scopeNote: "Hooks that come with plugins, skills or agents are not listed here yet.", search: "Search hooks", what: "hooks",
    empty: "No hooks yet. Hooks run your own scripts at set moments, such as before each tool. Ones you add to a Claude settings file show up here.",
    inFiles: (count: string) => `${count} in your settings files`, removeTitle: "Remove this hook?", removeConfirm: "Remove hook",
    removeBody: (what: string, scope: ClaudeScope) => `Stops “${what}” by removing it from your ${scope} settings. A backup of the file is kept.`,
  },
  {
    managedTitle: "Pemeriksaan keamanan dari claude-manager", managedNote: "Dijaga claude-manager untuk memeriksa tool sebelum jalan dan menjeda kerja saat mode tidur.",
    ownHooks: "Hook Anda sendiri", noMatches: "Tidak ada yang cocok. Kosongkan pencarian.",
    events: {
      PreToolUse: "sebelum setiap tool", PostToolUse: "setelah setiap tool", PostToolUseFailure: "setelah tool gagal", PostToolBatch: "setelah sekumpulan tool",
      UserPromptSubmit: "saat Anda mengirim pesan", SessionStart: "saat session mulai", SessionEnd: "saat session selesai",
      Stop: "saat Claude selesai membalas", StopFailure: "saat balasan gagal", SubagentStart: "saat helper mulai", SubagentStop: "saat helper selesai",
      Notification: "saat Claude mengirim pemberitahuan", PreCompact: "sebelum chat diringkas", PostCompact: "setelah chat diringkas",
      PermissionRequest: "saat Claude minta izin", Elicitation: "saat Claude meminta masukan Anda", ElicitationResult: "setelah Anda menjawab pertanyaan Claude",
      TeammateIdle: "saat agent rekan menganggur", TaskCompleted: "saat tugas selesai", InstructionsLoaded: "saat instruksi dimuat",
      ConfigChange: "saat pengaturan berubah", WorktreeCreate: "saat worktree dibuat", WorktreeRemove: "saat worktree dihapus", Setup: "saat penyiapan",
    },
    matchers: {
      Read: "membaca file", Grep: "membaca file", Glob: "membaca file", LS: "membaca file", NotebookRead: "membaca file",
      Edit: "mengubah file", Write: "mengubah file", MultiEdit: "mengubah file", NotebookEdit: "mengubah file",
      Bash: "command shell", BashOutput: "command shell", KillShell: "command shell", WebFetch: "web", WebSearch: "web",
      Task: "helper", Agent: "helper", TodoWrite: "list tugas",
      startup: "mulai pertama", resume: "session dilanjutkan", clear: "setelah dikosongkan", compact: "setelah diringkas",
    },
    someTools: "beberapa tool", andOthers: (list) => `${list} dan lainnya`, happens: (event) => `saat "${event}" terjadi`,
    only: (when, list) => `${when}: hanya ${list}`,
    fromPlugin: (name) => `Dari plugin ${name}`, fromApp: (app) => `Dari ${app}`,
    pluginPrefix: "Dari plugin ",
    safetyCheck: "Pemeriksaan keamanan", sleepCheck: "Pemeriksaan mode tidur", check: "Pemeriksaan", typeHook: (type) => `Hook ${type}`, yourScript: "Skrip Anda",
    scriptOf: (owner) => `Skrip ${owner}`,
    runs: (moment) => `Jalan ${moment}.`, runsMany: (n, two) => `Jalan pada ${n} momen, misalnya ${two}.`, and: " dan ",
    hideCommand: "Sembunyikan command", showCommand: "Lihat command", remove: "Hapus", removeAria: (what) => `Hapus hook: ${what}`,
    addedBy: (app) => `Ditambahkan oleh ${app}, program di komputer ini; bukan Anda yang menambahkannya di sini.`,
    groupLabel: (owner) => `Hook: ${owner}`, changeInProtection: "Ubah di pengaturan Protection", count: (n) => `${n} hook`,
    scopeNote: "Hook bawaan plugin, skill, atau agent belum ditampilkan di sini.", search: "Cari hook", what: "hook",
    empty: "Belum ada hook. Hook menjalankan skrip Anda sendiri pada momen tertentu, misalnya sebelum setiap tool. Yang Anda tambahkan ke file settings Claude akan muncul di sini.",
    inFiles: (count) => `${count} di file settings Anda`, removeTitle: "Hapus hook ini?", removeConfirm: "Hapus hook",
    removeBody: (what, scope) => `Menghentikan “${what}” dengan menghapusnya dari settings ${scope === "project" ? "proyek" : scope} Anda. Backup file disimpan.`,
  },
);

export const ENV_SAY = words(
  {
    setNew: "Set new value…", add: "Add env variable", redirect: "requests go to this address",
    removeBody: "The variable is removed from this settings file. A backup of the file is kept.",
    scopeLabel: { managed: "Managed settings", user: "User settings", project: "Project settings", local: "Local settings" } as Record<ClaudeScope, string>,
    notSet: "not set in any file", changeIn: (why: string, link: string) => `${why}; change it in ${link}`, managed: "set by managed settings; it can't be removed here",
    readOnlyFiles: (label: string) => `${label} are read-only here`, varName: "Variable name", newValueFor: (n: string) => `New value for ${n || "the variable"}`,
    saveAnyway: "Save anyway", saveVar: "Save variable", cancel: "Cancel",
    removeTitle: (name: string, label: string, path: string) => `Remove ${name} from ${label}${path}?`, removeVar: "Remove variable", cantRemove: (why: string) => `Can't remove: ${why}`,
    notUsed: "Not used by claude-manager; chats use the Connections list.", move: "Move to Connections",
    moveBody: "The token and base URL in this settings file become a connection in the list, then the variables are removed from the file (a backup of the file is kept). The value is never shown.",
    moveTitle: (scope: "user" | "project" | "local") => `Move the ${scope} settings connection?`, moved: "Moved to Connections.",
  },
  {
    setNew: "Isi nilai baru…", add: "Tambah env variable", redirect: "permintaan akan dikirim ke alamat ini",
    removeBody: "Variabel dihapus dari file settings ini. Backup file disimpan.",
    scopeLabel: { managed: "Settings managed", user: "Settings user", project: "Settings proyek", local: "Settings local" },
    notSet: "tidak diisi di file mana pun", changeIn: (why, link) => `${why}; ubah di ${link}`, managed: "diatur oleh settings managed; tidak bisa dihapus di sini",
    readOnlyFiles: (label) => `${label} hanya-baca di sini`, varName: "Nama variabel", newValueFor: (n) => `Nilai baru untuk ${n || "variabel ini"}`,
    saveAnyway: "Tetap simpan", saveVar: "Simpan variabel", cancel: "Tidak jadi",
    removeTitle: (name, label, path) => `Hapus ${name} dari ${label}${path}?`, removeVar: "Hapus variabel", cantRemove: (why) => `Tidak bisa dihapus: ${why}`,
    notUsed: "Tidak dipakai claude-manager; chat memakai list Connections.", move: "Pindahkan ke Connections",
    moveBody: "Token dan base URL di file settings ini menjadi koneksi di list, lalu variabelnya dihapus dari file (backup file disimpan). Nilainya tidak pernah ditampilkan.",
    moveTitle: (scope) => `Pindahkan koneksi dari settings ${scope === "project" ? "proyek" : scope}?`, moved: "Sudah dipindahkan ke Connections.",
  },
);

export const PLUGIN_SAY = words(
  {
    otherProject: "open that project to change it", builtinNote: "Come with Claude Code. Nothing to set up.",
    builtinTitle: (n: number) => plural(n, "built-in plugin"), other: "Other", update: "Update", uninstall: "Uninstall", enabled: "Enabled", disabled: "Disabled",
    updateAvailable: "Update available", updating: "Updating…",
    cliMissing: "Claude Code CLI not found on PATH", reloadHint: "Open chats take changes by themselves once they are idle. A chat in a terminal takes them at its next start.",
    uninstallBody: "The plugin is removed, but its data is kept.", none: "No plugins installed yet. Open Browse marketplaces below to install one.", noMatches: "No matches. Clear the search.",
    busy: { install: "Installing", uninstall: "Uninstalling", enable: "Enabling", disable: "Disabling", update: "Updating", "marketplace-update": "Updating marketplace" },
    builtinLabel: "Built-in plugins", listPlugins: "list plugins", cliError: "The Claude Code CLI returned an error",
    working: (id: string) => `Working on ${id}… this can take a few seconds.`, running: (verb: string, id: string) => `${verb} ${id}… other Claude settings saves wait until it finishes.`,
    installedFrom: (market: string) => `Installed from ${market}`, marketPlugins: (market: string) => `${market} plugins`,
    search: "Search plugins", refreshing: "Refreshing…", refresh: "Refresh", what: "plugins", uninstallTitle: (id: string) => `Uninstall ${id}?`, thisPlugin: "plugin",
    marketplaces: "Marketplaces", updateMarketplace: "Update marketplace", scopeFor: (id: string) => `Scope for ${id}`, user: "User", project: "Project", local: "Local",
    installing: "Installing…", install: "Install", browse: "Browse marketplaces", noneAvailable: "No marketplace plugins available. Refresh to look again.",
    pluginsFrom: (market: string) => `Plugins from ${market}`,
  },
  {
    otherProject: "buka proyek itu untuk mengubahnya", builtinNote: "Bawaan Claude Code. Tidak perlu disiapkan.",
    builtinTitle: (n) => `${n} plugin bawaan`, other: "Lainnya", update: "Update", uninstall: "Uninstall", enabled: "Aktif", disabled: "Mati",
    updateAvailable: "Ada update", updating: "Meng-update…",
    cliMissing: "Claude Code CLI tidak ditemukan di PATH", reloadHint: "Chat yang terbuka memakai perubahan sendiri setelah menganggur. Chat di terminal memakainya saat mulai berikutnya.",
    uninstallBody: "Plugin dihapus, tetapi datanya disimpan.", none: "Belum ada plugin terpasang. Buka Browse marketplaces di bawah untuk memasang satu.", noMatches: "Tidak ada yang cocok. Kosongkan pencarian.",
    busy: { install: "Memasang", uninstall: "Meng-uninstall", enable: "Mengaktifkan", disable: "Mematikan", update: "Meng-update", "marketplace-update": "Meng-update marketplace" },
    builtinLabel: "Plugin bawaan", listPlugins: "menampilkan plugin", cliError: "Claude Code CLI memberi error",
    working: (id) => `Sedang memproses ${id}… bisa beberapa detik.`, running: (verb, id) => `${verb} ${id}… penyimpanan settings Claude lain menunggu sampai selesai.`,
    installedFrom: (market) => `Terpasang dari ${market}`, marketPlugins: (market) => `Plugin ${market}`,
    search: "Cari plugin", refreshing: "Memuat ulang…", refresh: "Muat ulang", what: "plugin", uninstallTitle: (id) => `Uninstall ${id}?`, thisPlugin: "plugin",
    marketplaces: "Marketplaces", updateMarketplace: "Update marketplace", scopeFor: (id) => `Scope untuk ${id}`, user: "User", project: "Proyek", local: "Local",
    installing: "Memasang…", install: "Pasang", browse: "Browse marketplaces", noneAvailable: "Tidak ada plugin marketplace. Muat ulang untuk melihat lagi.",
    pluginsFrom: (market) => `Plugin dari ${market}`,
  },
);

export const MCP_SAY = words(
  {
    empty: "No MCP servers yet. An MCP server gives Claude extra tools, like reading your calendar or a database. To add one, follow its maker's setup steps, or install a plugin that includes one on the Plugins tab.",
    footer: "This list only reads your settings; nothing is started here. To turn a personal server on or off, type /mcp in a chat.",
    sessionOff: "Approved, but turned off in a session. Turn it back on with /mcp.",
    needsApproval: "Needs approval", rejected: "Rejected", shadowed: (by: string) => `Shadowed by ${by}`, anotherScope: "another scope", offInSession: "Off in a session",
    switchAria: (name: string, on: boolean) => `${name} ${on ? "enabled" : "disabled"}`, readOnly: (why: string) => `Read-only: ${why}`,
    dashboardReadOnly: "this dashboard was started read-only.", noSwitch: "this server has no switch here.", search: "Search MCP servers", what: "MCP servers",
  },
  {
    empty: "Belum ada MCP server. MCP server memberi Claude tool tambahan, misalnya membaca kalender atau database Anda. Untuk menambah, ikuti langkah dari pembuatnya, atau pasang plugin yang membawanya di tab Plugins.",
    footer: "List ini hanya membaca settings Anda; tidak ada yang dijalankan di sini. Untuk menyalakan atau mematikan server pribadi, ketik /mcp di chat.",
    sessionOff: "Sudah disetujui, tetapi dimatikan di satu session. Nyalakan lagi dengan /mcp.",
    needsApproval: "Perlu persetujuan", rejected: "Ditolak", shadowed: (by) => `Tertutup oleh ${by}`, anotherScope: "scope lain", offInSession: "Mati di satu session",
    switchAria: (name, on) => `${name} ${on ? "aktif" : "mati"}`, readOnly: (why) => `Hanya-baca: ${why}`,
    dashboardReadOnly: "dashboard ini dijalankan hanya-baca.", noSwitch: "server ini tidak punya sakelar di sini.", search: "Cari MCP server", what: "MCP server",
  },
);

export const HISTORY_SAY = words(
  {
    kind: { switch: "Switched", dead: "Token rejected", "all-exhausted": "All exhausted", "back-to-primary": "Back to primary", "owner-pick": "You picked" },
    refused: "Request refused", none: "none",
    moved: (managers: number, helpers: number) => `${[managers ? plural(managers, "manager") : "", helpers ? plural(helpers, "helper") : ""].filter(Boolean).join(", ")} moved`,
  },
  {
    kind: { switch: "Pindah", dead: "Token ditolak", "all-exhausted": "Semua habis kuota", "back-to-primary": "Kembali ke utama", "owner-pick": "Anda memilih" },
    refused: "Permintaan ditolak", none: "tidak ada",
    moved: (managers, helpers) => `${[managers ? `${managers} manager` : "", helpers ? `${helpers} helper` : ""].filter(Boolean).join(", ")} pindah`,
  },
);
