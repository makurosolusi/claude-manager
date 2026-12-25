// The words of Settings › Claude Code's Settings tab, in both languages. Setting keys and values stay as Claude Code names them.
import { words } from "../../lang/lang.ts";

const entry = (label: string, description: string) => ({ label, description });

/** Indonesian label and explanation of every key in claude.settings.catalog.ts. */
export const CATALOG_ID: Record<string, { label: string; description: string }> = {
  model: entry("Model utama", "Model yang dipakai Claude Code saat mulai."),
  effortLevel: entry("Tingkat usaha", "Seberapa banyak model bernalar secara bawaan."),
  outputStyle: entry("Gaya jawaban", "Gaya yang diterapkan pada jawaban."),
  language: entry("Bahasa jawaban", "Bahasa yang dipakai Claude untuk menjawab."),
  alwaysThinkingEnabled: entry("Berpikir lebih dalam", "Nyalakan berpikir lebih dalam untuk setiap permintaan."),
  fallbackModel: entry("Model cadangan", "Model yang dipakai saat model utama kelebihan beban."),
  availableModels: entry("Model tersedia", "Model yang ditawarkan di pemilih model."),
  includeCoAuthoredBy: entry("Baris co-author", "Sudah usang: menambah baris co-author Claude ke commit dan PR."),
  "attribution.commit": entry("Atribusi commit", "Teks yang ditambahkan ke pesan commit."),
  "attribution.pr": entry("Atribusi PR", "Teks yang ditambahkan ke deskripsi PR."),
  permissions: entry("Izin", "Aturan izin tool."),
  "permissions.allow": entry("Tool diizinkan", "Aturan tool yang berjalan tanpa bertanya."),
  "permissions.deny": entry("Tool ditolak", "Aturan tool yang selalu ditolak."),
  "permissions.ask": entry("Tanya dulu", "Aturan tool yang selalu bertanya sebelum berjalan."),
  "permissions.defaultMode": entry("Mode izin bawaan", "Mode izin saat session dimulai."),
  "permissions.additionalDirectories": entry("Folder tambahan", "Folder di luar proyek yang boleh dikerjakan Claude."),
  autoMode: entry("Mode otomatis", "Aturan untuk berjalan tanpa bertanya."),
  sandbox: entry("Mode aman untuk perintah", "Menjaga perintah yang dijalankan Claude tetap di area terlindung di komputer Anda."),
  "sandbox.enabled": entry("Jalankan perintah di mode aman", "Perintah berjalan di area terlindung sehingga tidak bisa mengubah bagian lain komputer Anda (macOS, Linux, WSL2)."),
  "sandbox.autoAllowBashIfSandboxed": entry("Tidak usah tanya untuk perintah mode aman", "Perintah yang sudah di mode aman langsung berjalan tanpa bertanya kepada Anda."),
  "sandbox.excludedCommands": entry("Perintah di luar mode aman", "Pola perintah yang berjalan di luar area terlindung."),
  skipDangerousModePermissionPrompt: entry("Lewati peringatan tanpa bertanya", "Lewati konfirmasi sebelum “Lewati semua permintaan izin” menyala."),
  autoMemoryEnabled: entry("Ingatan otomatis", "Izinkan Claude menyimpan ingatan sendiri."),
  respectGitignore: entry("Lewati file yang disembunyikan proyek", "Saat mencari file, Claude melewati file yang ditandai diabaikan oleh proyek (tercantum di .gitignore)."),
  autoUpdatesChannel: entry("Jalur pembaruan", "Jalur rilis sumber pembaruan Claude Code: latest, atau stable (sekitar seminggu di belakang)."),
  cleanupPeriodDays: entry("Simpan transkrip (hari)", "Berapa lama transkrip session disimpan."),
  claudeMdExcludes: entry("CLAUDE.md dikecualikan", "File CLAUDE.md yang tidak pernah dimuat."),
  theme: entry("Tema", "Tema warna tampilan terminal."),
  spinnerTipsEnabled: entry("Tips saat menunggu", "Tampilkan tips selagi Claude bekerja."),
  prefersReducedMotion: entry("Kurangi animasi", "Animasi di terminal lebih sedikit."),
  statusLine: entry("Baris status", "Perintah baris status buatan sendiri."),
  spinnerVerbs: entry("Kata saat menunggu", "Kata yang tampil di animasi tunggu."),
  companyAnnouncements: entry("Pengumuman", "Pesan yang tampil saat mulai."),
  hooks: entry("Hook otomatis","Perintah yang berjalan pada kejadian session."),
  disableAllHooks: entry("Matikan semua hook", "Semua hook tidak dijalankan."),
  env: entry("Variabel environment", "Variabel yang dipasang untuk setiap session."),
  apiKeyHelper: entry("Helper API key", "Skrip yang mencetak API key."),
  awsAuthRefresh: entry("Perbarui login AWS", "Perintah yang memperbarui kredensial AWS."),
  otelHeadersHelper: entry("Helper header telemetri", "Skrip yang mencetak header OpenTelemetry."),
  enabledPlugins: entry("Plugin aktif", "Plugin yang dinyalakan atau dimatikan."),
  extraKnownMarketplaces: entry("Marketplace tambahan", "Marketplace plugin yang ditambahkan file ini."),
  enableAllProjectMcpServers: entry("Percayai semua koneksi tool proyek", "Setujui setiap koneksi tool tambahan yang diminta proyek (tercantum di file .mcp.json)."),
  enabledMcpjsonServers: entry("Koneksi tool proyek disetujui", "Koneksi tool dari file .mcp.json proyek yang Anda setujui."),
  disabledMcpjsonServers: entry("Koneksi tool proyek ditolak", "Koneksi tool dari file .mcp.json proyek yang Anda tolak."),
};

export const LEAF_SAY = words(
  {
    "statusLine.command": "Status line command", "statusLine.refreshInterval": "Status line refresh (seconds)", "statusLine.type": "Status line type",
    "env.ANTHROPIC_DEFAULT_OPUS_MODEL": "Model for Opus", "env.ANTHROPIC_DEFAULT_SONNET_MODEL": "Model for Sonnet", "env.ANTHROPIC_DEFAULT_HAIKU_MODEL": "Model for Haiku",
  },
  {
    "statusLine.command": "Perintah baris status", "statusLine.refreshInterval": "Jeda segar baris status (detik)", "statusLine.type": "Jenis baris status",
    "env.ANTHROPIC_DEFAULT_OPUS_MODEL": "Model untuk Opus", "env.ANTHROPIC_DEFAULT_SONNET_MODEL": "Model untuk Sonnet", "env.ANTHROPIC_DEFAULT_HAIKU_MODEL": "Model untuk Haiku",
  },
);

export const OPTION_SAY = words(
  {
    "permissions.defaultMode": {
      default: "Ask before risky actions", acceptEdits: "Accept file edits without asking", plan: "Plan only, change nothing", auto: "Let Claude decide what is safe",
      dontAsk: "Only tools you approved", bypassPermissions: "Skip all permission prompts", manual: "Ask every time",
    },
    effortLevel: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high" },
    autoUpdatesChannel: { latest: "Latest", stable: "Stable (about a week behind)" },
    theme: {
      auto: "Follows your system", dark: "Dark", light: "Light", "dark-daltonized": "Dark, color-blind friendly", "light-daltonized": "Light, color-blind friendly",
      "dark-ansi": "Dark, terminal colors", "light-ansi": "Light, terminal colors",
    },
  },
  {
    "permissions.defaultMode": {
      default: "Tanya sebelum aksi berisiko", acceptEdits: "Terima perubahan file tanpa bertanya", plan: "Hanya membuat rencana, tidak mengubah apa pun", auto: "Claude yang menilai mana yang aman",
      dontAsk: "Hanya tool yang Anda setujui", bypassPermissions: "Lewati semua permintaan izin", manual: "Selalu tanya",
    },
    effortLevel: { low: "Rendah", medium: "Sedang", high: "Tinggi", xhigh: "Sangat tinggi" },
    autoUpdatesChannel: { latest: "Terbaru", stable: "Stabil (sekitar seminggu di belakang)" },
    theme: {
      auto: "Mengikuti sistem Anda", dark: "Gelap", light: "Terang", "dark-daltonized": "Gelap, ramah buta warna", "light-daltonized": "Terang, ramah buta warna",
      "dark-ansi": "Gelap, warna terminal", "light-ansi": "Terang, warna terminal",
    },
  },
);

/** The host's own English notes (defaults, why a key is read-only) by their exact text; an unknown one shows as it came. */
export const HOST_NOTE_ID: Readonly<Record<string, string>> = {
  "extended thinking stays on": "Berpikir lebih dalam tetap menyala",
  "replaced by Commit attribution": "Diganti oleh Atribusi commit",
  "Claude asks before risky actions": "Claude bertanya sebelum aksi berisiko",
  "a warning shows before “Skip all permission prompts” turns on": "Peringatan tampil sebelum “Lewati semua permintaan izin” menyala",
  "each project server is asked about": "Setiap server proyek ditanyakan dulu",
  "a plugin is on once installed": "Plugin aktif begitu terpasang",
  "runs a command, so it is edited in the JSON file, not here": "menjalankan perintah, jadi diubah di file JSON, bukan di sini",
  "runs a command, so it is edited in the settings file; the Status line setting turns claude-manager's line on or off": "menjalankan perintah, jadi diubah di file settings; pengaturan Status line menyalakan atau mematikan baris milik claude-manager",
  "hooks are listed on the Hooks tab; claude-manager's own follow the Agents or Protection page": "hook ada di tab Hooks; milik claude-manager mengikuti halaman Agents atau Protection",
  "adds a plugin source that can run code; manage it on the Plugins tab": "menambah sumber plugin yang bisa menjalankan kode; kelola di tab Plugins",
  "it runs code, holds a secret, or is not a plain setting; edit the settings file": "ini menjalankan kode, menyimpan rahasia, atau bukan pengaturan biasa; ubah di file settings",
  "not a valid environment variable name; edit the settings file": "bukan nama variabel environment yang sah; ubah di file settings",
  "this plugin id has characters the page can't write; manage it on the Plugins tab": "id plugin ini berisi karakter yang tidak bisa ditulis halaman ini; kelola di tab Plugins",
  "a group of settings; edit the keys inside it": "kumpulan pengaturan; ubah kunci di dalamnya",
  "the key name has characters the page can't write; edit the settings file": "nama kunci berisi karakter yang tidak bisa ditulis halaman ini; ubah di file settings",
};

export const DEFAULT_SAY = words(
  {
    claudeDefault: "Claude Code's default", onByDefault: "On by default", offByDefault: "Off by default",
    isDefault: (v: string) => `${v} (default)`, deprecated: "Deprecated: replaced by Commit attribution",
  },
  {
    claudeDefault: "Bawaan Claude Code", onByDefault: "Aktif secara bawaan", offByDefault: "Mati secara bawaan",
    isDefault: (v: string) => `${v} (bawaan)`, deprecated: "Sudah usang: diganti oleh Atribusi commit",
  },
);

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export const SETTINGS_SAY = words(
  {
    groups: {
      "Model and output": "Model and output", Permissions: "Permissions", "Memory and context": "Memory and context", Interface: "Interface",
      "Hooks and automation": "Hooks and automation", Environment: "Environment", "Plugins and MCP": "Plugins and MCP", Other: "Other",
    },
    scope: { managed: "managed", user: "user", project: "project", local: "local" },
    badge: { managed: "Managed", local: "Local", project: "Project", user: "User", plugin: "Plugin", ancestor: "Ancestor" },
    readOnlyBanner: "This dashboard was started read-only, so settings can be read but not changed here.",
    approx: "What your settings files say. A running session can differ; type /status in it to see what it really uses.",
    saved: "Saved.", nothingChanged: (file: string) => `Nothing changed in ${file} settings`, search: "Search settings", effective: "Effective", raw: "Raw", what: "settings",
    valueHidden: "value hidden", fallbackWhy: "edit the settings file",
    openHooks: "Open Hooks tab", openPlugins: "Open Plugins tab", hooksOn: (n: number) => `Hooks on ${plural(n, "event")}`,
    pluginsSet: (n: number) => `${plural(n, "plugin")} turned on or off`, sources: (n: number) => plural(n, "plugin source"),
    moreTitle: (n: number) => `More settings (${n})`, moreLabel: "More settings",
    byManaged: "set by managed settings", byOurs: "set by claude-manager", byNobody: "can't be changed here",
    foldLine: (n: number, more: boolean, who: string, list: string) => `${n}${more ? " more" : ""} ${who} (${list})`,
    notOn: "Not turned on", alsoSet: (names: string, winner: string) => `Also set in ${names}; the ${winner} value wins.`, highest: "highest",
    overrides: (names: string) => `Overrides ${names}`, show: "Show", hide: "Hide", empty: "No settings are set here yet.",
    saveSetting: "Save setting", saveAnyway: "Save anyway", lockManaged: "Set by managed settings",
    lockOurs: "Set by claude-manager; change it on the Agents or Protection page",
    statusLock: "Kept by claude-manager so the status line works", statusLink: "Status line setting",
    tierLock: "Set by claude-manager: the model behind each tier", modelsLink: "Models setting",
    agentLock: "Set by claude-manager: the main agent", agentsLink: "Agents page",
    newValue: (name: string) => `New value for ${name}`, edit: "Edit", editKey: (key: string) => `Edit ${key}`,
    on: "On", off: "Off", reset: "Reset to default", resetKey: (key: string) => `Reset ${key} to default`,
    cantRemove: (why: string) => `Can't remove: ${why}`, removeVar: "Remove variable",
    removeItem: (item: string) => `Remove ${item}`, addTo: (name: string) => `Add to ${name}`, add: "Add",
    notJson: (why: string) => `Not valid JSON: ${why}`, wholeNumber: (min: number, max: number) => `Enter a whole number from ${min} to ${max}.`,
    sharedWarning: "shared: committed files reach teammates", saveTo: "Save to", local: "Local", project: "Project", user: "User",
    copied: "Copied", copy: "Copy", close: "Close", copyPath: "Copy path", copyPathOf: (path: string) => `Copy path ${path}`, noFile: "File does not exist.",
    hidden: "Hidden", items: (n: number) => plural(n, "item"), keys: (n: number) => plural(n, "key"), showName: (name: string) => `Show ${name}`,
  },
  {
    groups: {
      "Model and output": "Model dan jawaban", Permissions: "Izin", "Memory and context": "Ingatan dan konteks", Interface: "Tampilan",
      "Hooks and automation": "Hook dan otomatisasi", Environment: "Variabel environment", "Plugins and MCP": "Plugin dan MCP", Other: "Lainnya",
    },
    scope: { managed: "managed", user: "user", project: "proyek", local: "local" },
    badge: { managed: "Managed", local: "Local", project: "Proyek", user: "User", plugin: "Plugin", ancestor: "Folder induk" },
    readOnlyBanner: "Dashboard ini dijalankan hanya-baca, jadi pengaturan bisa dilihat tetapi tidak bisa diubah di sini.",
    approx: "Ini isi file settings Anda. Session yang sedang berjalan bisa berbeda; ketik /status di session itu untuk melihat yang benar-benar dipakai.",
    saved: "Tersimpan.", nothingChanged: (file: string) => `Tidak ada yang berubah di settings ${file}`, search: "Cari pengaturan", effective: "Berlaku", raw: "Mentah", what: "pengaturan",
    valueHidden: "nilai disembunyikan", fallbackWhy: "ubah di file settings",
    openHooks: "Buka tab Hooks", openPlugins: "Buka tab Plugins", hooksOn: (n: number) => `Hook pada ${n} kejadian`,
    pluginsSet: (n: number) => `${n} plugin dinyalakan atau dimatikan`, sources: (n: number) => `${n} sumber plugin`,
    moreTitle: (n: number) => `Pengaturan lainnya (${n})`, moreLabel: "Pengaturan lainnya",
    byManaged: "diatur oleh managed settings", byOurs: "diatur oleh claude-manager", byNobody: "tidak bisa diubah di sini",
    foldLine: (n: number, more: boolean, who: string, list: string) => `${n}${more ? " lagi" : ""} ${who} (${list})`,
    notOn: "Belum dinyalakan", alsoSet: (names: string, winner: string) => `Juga diatur di ${names}; nilai ${winner} yang menang.`, highest: "tertinggi",
    overrides: (names: string) => `Mengalahkan ${names}`, show: "Tampilkan", hide: "Sembunyikan", empty: "Belum ada pengaturan di sini.",
    saveSetting: "Simpan pengaturan", saveAnyway: "Tetap simpan", lockManaged: "Diatur oleh managed settings",
    lockOurs: "Diatur oleh claude-manager; ubah di halaman Agents atau Protection",
    statusLock: "Dijaga claude-manager agar baris status berfungsi", statusLink: "Pengaturan Status line",
    tierLock: "Diatur oleh claude-manager: model di balik setiap tingkat", modelsLink: "Pengaturan Models",
    agentLock: "Diatur oleh claude-manager: agent utama", agentsLink: "Halaman Agents",
    newValue: (name: string) => `Nilai baru untuk ${name}`, edit: "Ubah", editKey: (key: string) => `Ubah ${key}`,
    on: "Aktif", off: "Mati", reset: "Atur ulang ke bawaan", resetKey: (key: string) => `Atur ulang ${key} ke bawaan`,
    cantRemove: (why: string) => `Tidak bisa dihapus: ${why}`, removeVar: "Hapus variabel",
    removeItem: (item: string) => `Hapus ${item}`, addTo: (name: string) => `Tambah ke ${name}`, add: "Tambah",
    notJson: (why: string) => `JSON tidak sah: ${why}`, wholeNumber: (min: number, max: number) => `Isi bilangan bulat dari ${min} sampai ${max}.`,
    sharedWarning: "dibagikan: file yang di-commit sampai ke rekan tim", saveTo: "Simpan ke", local: "Local", project: "Proyek", user: "User",
    copied: "Tersalin", copy: "Salin", close: "Tutup", copyPath: "Salin path", copyPathOf: (path: string) => `Salin path ${path}`, noFile: "File tidak ada.",
    hidden: "Disembunyikan", items: (n: number) => `${n} item`, keys: (n: number) => `${n} kunci`, showName: (name: string) => `Tampilkan ${name}`,
  },
);
