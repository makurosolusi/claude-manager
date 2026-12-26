import { words } from "../../lang/lang.ts";

/** The words of the Live sessions tab and its cells; session states and context levels are keyed by their data values. */
export const LIVE_SAY = words(
  {
    status: { live: "Live", idle: "Idle", ended: "Ended" }, level: { ok: "OK", warn: "Warning", danger: "Critical" },
    noGrouping: "No grouping", project: "Project", contextLevel: "Context level", under: (pct: number) => `Under ${pct}%`, levelContext: (level: string) => `${level} context`,
    session: "Session", statusLabel: "Status", model: "Model", context: "Context", contextUsed: "Context used", used: "Used", usedPct: (pct: number) => `${pct}% used`,
    nearlyFull: "Memory nearly full. Claude may soon shorten the earlier chat.", costEst: "Cost (est.)", cost: "Cost", lastActive: "Last active", actions: "Actions", working: "Working…",
    title: "Live sessions", noun: "sessions", emptyTitle: "No live sessions", search: "Search title, id or project…",
    description: (min: number) => `Claude sessions active in the last ${min} minutes. Continue one in the dashboard to chat with it from any device.`,
    emptyLine: (min: number) => `Nothing ran in the last ${min} minutes. Sessions show here while Claude works.`,
    active: (n: string, one: boolean) => `${n} active ${one ? "session" : "sessions"}`,
    loadFailed: (why: string) => `Couldn't load live sessions. ${why}`,
  },
  {
    status: { live: "Langsung", idle: "Diam", ended: "Selesai" }, level: { ok: "Aman", warn: "Peringatan", danger: "Kritis" },
    noGrouping: "Tanpa kelompok", project: "Proyek", contextLevel: "Tingkat konteks", under: (pct) => `Di bawah ${pct}%`, levelContext: (level) => `Konteks ${level}`,
    session: "Sesi", statusLabel: "Status", model: "Model", context: "Konteks", contextUsed: "Konteks terpakai", used: "Terpakai", usedPct: (pct) => `${pct}% terpakai`,
    nearlyFull: "Ingatan hampir penuh. Claude mungkin segera meringkas obrolan awal.", costEst: "Biaya (perkiraan)", cost: "Biaya", lastActive: "Terakhir aktif", actions: "Tindakan", working: "Memproses…",
    title: "Live sessions", noun: "sesi", emptyTitle: "Tidak ada sesi langsung", search: "Cari judul, id, atau proyek…",
    description: (min) => `Sesi Claude yang aktif dalam ${min} menit terakhir. Lanjutkan salah satunya di dashboard untuk chat dengannya dari perangkat mana pun.`,
    emptyLine: (min) => `Tidak ada yang berjalan dalam ${min} menit terakhir. Sesi tampil di sini selagi Claude bekerja.`,
    active: (n) => `${n} sesi aktif`,
    loadFailed: (why) => `Sesi langsung belum bisa dimuat. ${why}`,
  },
);
