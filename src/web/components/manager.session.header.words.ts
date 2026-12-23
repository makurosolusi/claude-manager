import { words } from "../../lang/lang.ts";
import { fmtInt } from "@/lib/format.ts";

/** The words of the manager page's header. */
export const SAY = words(
  {
    tip: { chat: "Chat: you talk to it on this page.", terminal: "Terminal: the real Claude Code screen, running on the host." },
    mode: { chat: "Chat", terminal: "Terminal" }, used: "Context used", context: (pct: number) => `${pct}% context`, back: "Back to managers", rename: "Rename manager",
    isDefault: "Default for this project", interrupt: "Interrupt", resume: "Resume", connTitle: "The connection this manager runs on", conn: (name: string) => `Connection: ${name}`,
    runsIn: (mode: string) => `Runs in: ${mode}`, profile: (name: string) => `${name}'s profile`, modelFailed: (why: string) => `Model not changed: ${why}`, project: "this project",
  },
  {
    tip: { chat: "Chat: Anda berbicara dengannya di halaman ini.", terminal: "Terminal: layar Claude Code asli, berjalan di host." },
    mode: { chat: "Chat", terminal: "Terminal" }, used: "Ingatan terpakai", context: (pct) => `ingatan ${fmtInt(pct)}%`, back: "Kembali ke daftar manager", rename: "Ganti nama manager",
    isDefault: "Bawaan untuk proyek ini", interrupt: "Sela", resume: "Lanjutkan", connTitle: "Koneksi yang dipakai manager ini", conn: (name) => `Koneksi: ${name}`,
    runsIn: (mode) => `Berjalan di: ${mode}`, profile: (name) => `Profil ${name}`, modelFailed: (why) => `Model tidak diganti: ${why}`, project: "proyek ini",
  },
);
