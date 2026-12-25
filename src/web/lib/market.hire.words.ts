import { words } from "../../lang/lang.ts";

const s = (n: number) => (n === 1 ? "" : "s");

/** Texts of the Hire page past browsing: welcome, adding a market, hiring, one agent's page, the installed and markets tabs. */
export const SAY = words({
  steps: ["Add a market and confirm its signing key", "Browse agents and the tools they ask for", "Preview, then hire into a team"],
  samples: {
    reviewer: { title: "Code reviewer", line: "Finds the bug before it ships" },
    tester: { title: "Test writer", line: "Pins every fix with a test" },
    writer: { title: "Docs helper", line: "Keeps the README true" },
  },
  samplesAria: "Agents you could hire", welcomeTitle: "Hire ready-made agents",
  welcomeLead: "A market is a catalogue of agents other people publish. Add one, then hire its reviewers, testers and auditors into your teams.",
  welcomeSafe: "Every agent is signature-checked, and you preview its tools before you hire it.",
  connectLocal: (host: string) => `Connect to local market (${host})`, found: (name: string) => `${name} found on this machine`, addAnother: "Add another market",
  addMarket: "Add a market", readOnlyAdd: "Read-only: add a market with", how: "How it works",

  fingerprint: "Signing key fingerprint",
  pins: "Adding pins this key: every agent you hire from this market must be signed by it, and you'll be warned if this key ever changes.",
  compare: "Compare it with the fingerprint the market publishes. A signature proves who published an agent, not that its prompt is safe: you still preview each agent before hiring it.",
  added: (name: string) => `Added ${name}. Its agents are ready to browse.`, trustTitle: "Trust this market?", trust: "Trust & add", checkMarket: "Check market",
  address: "Market address", addressHint: "We fetch its name, agent count and signing key for you to review. Nothing is added yet.",

  chooseEdit: "Choose Keep mine or Take update.", tickTools: "Tick “I accept the new tools” to continue.", tickCode: "Tick “I've reviewed the code changes” to continue.", tickOlder: "Tick “Install the older version” to continue.",
  updated: (name: string, v: string, backup?: string) => `Updated ${name} to v${v}.${backup ? ` Your edited skill folder was backed up to ${backup}.` : ""}`,
  fired: (name: string) => `Fired ${name}.`, updateTitle: (name: string) => `Update ${name}?`, fireTitle: (name: string) => `Fire ${name}?`,
  applyUpdate: "Apply update", fireBackup: "Fire and back up", fire: "Fire", update: "Update", checking: "Checking…", hire: "Hire",
  older: (to: string, from: string) => `Install the older version (v${to}; you have v${from})`,

  codeWarning: "This agent includes code that runs on your computer", codeFiles: "Code files", executable: "executable",
  fileTotal: (n: number, size: string) => `${n} file${s(n)}, ${size} in total`, consent: "Code consent", viewListing: "View on the market",
  consentHire: "I've reviewed the code and want to install it", consentUpdate: "I've reviewed the code changes and want to update",
  changes: { added: "Added", removed: "Removed", changed: "Changed" }, changeFiles: (label: string) => `${label} code files`,

  revokedTitle: (what: string) => `${what} was revoked by the market`, reason: (r: string) => `Reason: ${r || "none given"}`,
  sparkline: (days: number) => `Installs per day, last ${days} days`,
  noTools: "This agent names no tools, so Claude Code gives it every tool, including running commands and reaching the network.",
  permissions: "Permissions", highRisk: "High risk", lowRisk: "Low risk", trustPanel: "Trust", signed: "Signature checked on hire",
  signedLine: "Hire downloads the file, checks its sha256 and the market's signature with the pinned key, and refuses anything that does not match.",
  market: "Market", pinnedKey: "Pinned key", shaOf: (v: string) => `sha256 of v${v}`, author: "Author", license: "License",
  byMarket: " (verified by the market)", notVerified: " (not verified)", purpose: "Purpose", noSkills: "No skills listed.",
  category: (c: string) => `Category ${c}`, needsMcp: (names: string) => `needs MCP servers ${names}`,
  total: (n: string) => `${n} total`, created: (at: string) => `Created ${at}`, updatedAt: (at: string) => `updated ${at}`,
  latest: "Latest", withdrawn: "Withdrawn", noChangelog: "No changelog.", noReviews: "No reviews yet.", outOf: (r: number) => `${r} out of 5`,
  verified: "verified author", downloads: (n: string) => `${n} downloads`, stale: "The market did not answer; this is the last copy we have.",
  version: (v: string) => `Version ${v}`, thisAgent: "This agent", agentSections: "Agent sections", tools: "Tools it gets",

  runWarning: "Agents run with your tools. Review before hiring.", checked: (id: string, v: string, market: string) => `${id} v${v} from ${market}, signature checked.`,
  promptTooLarge: "The prompt is too large to compare here.", promptSame: "The prompt is unchanged.", promptChanges: "Prompt changes",
  versions: (from: string, to: string) => `${from} to ${to}`, addsTools: (names: string) => `This version adds tools: ${names}`, acceptTools: "I accept the new tools",
  youEdited: "You edited this agent after hiring it", skillEdited: "The skill folder was edited too (its scripts or files differ from what was installed).",
  keepMine: "Keep mine", keepBoth: "Your text and your edited skill folder stay; the update is marked as seen.", keepText: "Your text stays; the update is marked as seen.",
  takeUpdate: "Take update", takeBoth: "Replaces your copy and the skill folder; both are backed up first.", takeText: "Replaces your copy; your version is backed up first.",
  fireEdited: "You edited this agent after hiring it. Firing removes it anyway; a backup of your edited copy is saved first.", firePlain: "Removes it from your team and from every roster.",
  installTitle: (name: string | null) => `Install ${name ?? "agent"}?`,

  openAgent: "Open agent", viewInMarket: "View in market", updateTo: (v: string) => `Update to v${v}`,
  marketRemoved: "market removed", checkedAt: "checked", checkedAll: "Checked every market for updates and revocations.",
  nothingHired: "Nothing hired from a market yet", nothingHiredLine: "Agents you hire show up here with their updates and any revocation.", browse: "Browse agents",
  fromMarkets: (n: number) => `${n} agent${s(n)} from markets`, updates: (n: number) => `${n} update${s(n)} available`, revokedCount: (n: number) => `${n} revoked`,
  checkUpdates: "Check for updates", hiredList: "Hired from markets",

  trusted: (n: number) => `${n} trusted market${s(n)}. Their agents must be signed by the key pinned here.`, noMarket: "No market yet.", addWith: "Add one with",
  agents: "Agents", lastRefresh: "Last refresh", never: "Not refreshed yet", key: "Key", fingerprintShort: "Fingerprint",
  refreshed: (name: string) => `Refreshed ${name}.`, refreshing: "Refreshing…", refresh: "Refresh", remove: "Remove",
  removeTitle: (name: string | null) => `Remove ${name ?? "market"}?`, removeMarket: "Remove market", removed: (name: string) => `Removed ${name}.`,
  removeLine: "Its pinned key is forgotten. Agents you hired from it stay in your team, but they will no longer get updates or revocation warnings.",

  hiredFrom: (name: string, market: string) => `Hired ${name} from ${market}`, addedTo: (teams: string) => `Added to ${teams}.`, addToDivision: "Add to a division",

  publishToken: "Publish token:", tokenSaved: (handle?: string, last4?: string) => `Saved${handle ? ` for @${handle}` : ""}${last4 ? ` (…${last4})` : ""}`, notSet: "Not set",
  tokenWhere: "Create one with the publish scope in the market's Settings › Tokens.", tokenStored: (name: string) => `Publish token saved for ${name}.`,
  tokenFor: (name: string) => `Publish token for ${name}`, replaceToken: "Replace token", pasteToken: "Paste token", save: "Save", tokenRemoved: (name: string) => `Publish token removed for ${name}.`,
}, {
  steps: ["Tambah market dan konfirmasi signing key-nya", "Lihat agent dan tool yang dimintanya", "Preview, lalu hire ke tim"],
  samples: {
    reviewer: { title: "Peninjau kode", line: "Menemukan bug sebelum dirilis" },
    tester: { title: "Penulis test", line: "Mengunci setiap perbaikan dengan test" },
    writer: { title: "Helper dokumentasi", line: "Menjaga README tetap benar" },
  },
  samplesAria: "Agent yang bisa Anda hire", welcomeTitle: "Hire agent siap pakai",
  welcomeLead: "Market adalah katalog agent yang di-publish orang lain. Tambahkan satu, lalu hire reviewer, tester, dan auditornya ke tim Anda.",
  welcomeSafe: "Tanda tangan setiap agent dicek, dan Anda melihat preview tool-nya sebelum hire.",
  connectLocal: (host) => `Sambungkan ke market lokal (${host})`, found: (name) => `${name} ditemukan di komputer ini`, addAnother: "Tambah market lain",
  addMarket: "Tambah market", readOnlyAdd: "Hanya baca: tambah market dengan", how: "Cara kerjanya",

  fingerprint: "Fingerprint signing key",
  pins: "Menambah market mengunci key ini: setiap agent yang Anda hire dari market ini harus ditandatangani dengannya, dan Anda diberi tahu bila key ini berubah.",
  compare: "Cocokkan dengan fingerprint yang diterbitkan market. Tanda tangan membuktikan siapa penerbit agent, bukan bahwa prompt-nya aman: Anda tetap melihat preview tiap agent sebelum hire.",
  added: (name) => `${name} ditambahkan. Agent-nya siap dilihat.`, trustTitle: "Percayai market ini?", trust: "Percayai & tambah", checkMarket: "Cek market",
  address: "Alamat market", addressHint: "Kami ambil nama, jumlah agent, dan signing key-nya untuk Anda cek. Belum ada yang ditambahkan.",

  chooseEdit: "Pilih Simpan punya saya atau Ambil update.", tickTools: "Centang “Saya terima tool baru” untuk lanjut.", tickCode: "Centang “Saya sudah cek perubahan kode” untuk lanjut.", tickOlder: "Centang “Pasang versi lama” untuk lanjut.",
  updated: (name, v, backup) => `${name} diperbarui ke v${v}.${backup ? ` Folder skill yang Anda ubah dibackup ke ${backup}.` : ""}`,
  fired: (name) => `${name} di-fire.`, updateTitle: (name) => `Update ${name}?`, fireTitle: (name) => `Fire ${name}?`,
  applyUpdate: "Terapkan update", fireBackup: "Backup lalu fire", fire: "Fire", update: "Update", checking: "Mengecek…", hire: "Hire",
  older: (to, from) => `Pasang versi lama (v${to}; Anda punya v${from})`,

  codeWarning: "Agent ini berisi kode yang berjalan di komputer Anda", codeFiles: "File kode", executable: "bisa dijalankan",
  fileTotal: (n, size) => `${n} file, total ${size}`, consent: "Persetujuan kode", viewListing: "Lihat di market",
  consentHire: "Saya sudah cek kodenya dan ingin memasangnya", consentUpdate: "Saya sudah cek perubahan kode dan ingin update",
  changes: { added: "Ditambah", removed: "Dihapus", changed: "Diubah" }, changeFiles: (label) => `File kode: ${label}`,

  revokedTitle: (what) => `${what} dicabut oleh market`, reason: (r) => `Alasan: ${r || "tidak disebutkan"}`,
  sparkline: (days) => `Pemasangan per hari, ${days} hari terakhir`,
  noTools: "Agent ini tidak menyebut tool, jadi Claude Code memberinya semua tool, termasuk menjalankan perintah dan mengakses jaringan.",
  permissions: "Izin", highRisk: "Risiko tinggi", lowRisk: "Risiko rendah", trustPanel: "Kepercayaan", signed: "Tanda tangan dicek saat hire",
  signedLine: "Saat hire, file di-download lalu sha256 dan tanda tangan market dicek dengan key yang dikunci. Yang tidak cocok ditolak.",
  market: "Market", pinnedKey: "Key dikunci", shaOf: (v) => `sha256 v${v}`, author: "Pembuat", license: "Lisensi",
  byMarket: " (diverifikasi market)", notVerified: " (belum diverifikasi)", purpose: "Tujuan", noSkills: "Tidak ada skill yang disebut.",
  category: (c) => `Category ${c}`, needsMcp: (names) => `perlu MCP server ${names}`,
  total: (n) => `total ${n}`, created: (at) => `Dibuat ${at}`, updatedAt: (at) => `diperbarui ${at}`,
  latest: "Terbaru", withdrawn: "Ditarik", noChangelog: "Tidak ada changelog.", noReviews: "Belum ada ulasan.", outOf: (r) => `${r} dari 5`,
  verified: "pembuat terverifikasi", downloads: (n) => `${n} download`, stale: "Market tidak menjawab. Ini salinan terakhir.",
  version: (v) => `Versi ${v}`, thisAgent: "Agent ini", agentSections: "Bagian agent", tools: "Tool yang didapat",

  runWarning: "Agent berjalan dengan tool Anda. Cek dulu sebelum hire.", checked: (id, v, market) => `${id} v${v} dari ${market}, tanda tangan sudah dicek.`,
  promptTooLarge: "Prompt terlalu besar untuk dibandingkan di sini.", promptSame: "Prompt tidak berubah.", promptChanges: "Perubahan prompt",
  versions: (from, to) => `${from} ke ${to}`, addsTools: (names) => `Versi ini menambah tool: ${names}`, acceptTools: "Saya terima tool baru",
  youEdited: "Anda mengubah agent ini setelah hire", skillEdited: "Folder skill juga diubah (script atau file-nya beda dari yang dipasang).",
  keepMine: "Simpan punya saya", keepBoth: "Teks dan folder skill Anda tetap; update ditandai sudah dilihat.", keepText: "Teks Anda tetap; update ditandai sudah dilihat.",
  takeUpdate: "Ambil update", takeBoth: "Mengganti salinan Anda dan folder skill; keduanya dibackup dulu.", takeText: "Mengganti salinan Anda; versi Anda dibackup dulu.",
  fireEdited: "Anda mengubah agent ini setelah hire. Fire tetap menghapusnya; salinan yang Anda ubah dibackup dulu.", firePlain: "Menghapusnya dari tim Anda dan dari semua roster.",
  installTitle: (name) => `Pasang ${name ?? "agent"}?`,

  openAgent: "Buka agent", viewInMarket: "Lihat di market", updateTo: (v) => `Update ke v${v}`,
  marketRemoved: "market dihapus", checkedAt: "dicek", checkedAll: "Semua market sudah dicek untuk update dan pencabutan.",
  nothingHired: "Belum ada yang di-hire dari market", nothingHiredLine: "Agent yang Anda hire muncul di sini, lengkap dengan update dan pencabutannya.", browse: "Lihat agent",
  fromMarkets: (n) => `${n} agent dari market`, updates: (n) => `${n} update tersedia`, revokedCount: (n) => `${n} dicabut`,
  checkUpdates: "Cek update", hiredList: "Di-hire dari market",

  trusted: (n) => `${n} market dipercaya. Agent-nya harus ditandatangani dengan key yang dikunci di sini.`, noMarket: "Belum ada market.", addWith: "Tambah dengan",
  agents: "Agent", lastRefresh: "Refresh terakhir", never: "Belum pernah di-refresh", key: "Key", fingerprintShort: "Fingerprint",
  refreshed: (name) => `${name} sudah di-refresh.`, refreshing: "Me-refresh…", refresh: "Refresh", remove: "Hapus",
  removeTitle: (name) => `Hapus ${name ?? "market"}?`, removeMarket: "Hapus market", removed: (name) => `${name} dihapus.`,
  removeLine: "Key yang dikunci dilupakan. Agent yang Anda hire dari sini tetap di tim, tapi tidak lagi mendapat update atau peringatan pencabutan.",

  hiredFrom: (name, market) => `${name} di-hire dari ${market}`, addedTo: (teams) => `Ditambahkan ke ${teams}.`, addToDivision: "Tambah ke division",

  publishToken: "Token publish:", tokenSaved: (handle, last4) => `Tersimpan${handle ? ` untuk @${handle}` : ""}${last4 ? ` (…${last4})` : ""}`, notSet: "Belum diisi",
  tokenWhere: "Buat token dengan scope publish di Settings › Tokens milik market.", tokenStored: (name) => `Token publish untuk ${name} disimpan.`,
  tokenFor: (name) => `Token publish untuk ${name}`, replaceToken: "Ganti token", pasteToken: "Tempel token", save: "Simpan", tokenRemoved: (name) => `Token publish untuk ${name} dihapus.`,
});
