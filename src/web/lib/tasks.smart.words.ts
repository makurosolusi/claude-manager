// What the Tasks card says, in both languages. Times, spans and the decisions' names come from requests.words.ts.
import { fmtDuration, fmtInt } from "./format.ts";
import { ago } from "./reminders.view.ts";
import { words } from "../../lang/lang.ts";

const MINUTE_MS = 60_000;

export const TASK_WORDS = words(
  {
    one: "task waiting for the team", many: "tasks waiting for the team", waiting: "waiting for the team", inProgress: (n: number) => `${n} in progress`, queued: "Nothing queued",
    finished: (name?: string) => (name ? `${name} finished` : "Finished"), see: (said: string) => `${said}. See if the result is what you asked for.`, checks: (said: string) => `${said}. The manager checks it.`,
    done: "Done", cancelled: "Cancelled", ended: (word: string, ms: number) => `${word} ${ago(ms)} ago`, none: "No tasks yet. They appear when this manager plans work.",
    upNext: (name?: string) => (name ? `Up next for ${name}` : "Up next"), stuck: (why?: string) => (why ? `Stuck: ${why}` : "Stuck. Open to see why."),
    working: (name?: string) => (name ? `${name} is working on it` : "Someone is working on it"), all: "See all work", list: "tasks", filter: "Filter tasks", more: "More",
    failed: (why: string) => `Could not load finished work: ${why}`,
    sections: { stuck: "Stuck", check: "To check", doing: "Running", next: "Up next", done: "Done" },
    made: { askedAgo: (span: string) => `Made ${span} ago`, askedYesterday: (time: string) => `Made yesterday ${time}`, askedOn: (date: string, span: string) => `Made ${date} · ${span} ago` },
    timeUsed: (used: number, usual: number) => `${fmtInt(used)} of about ${fmtInt(usual)} min`,
    open: "Open", resumed: "Back with the team.",
    noneNow: "No tasks right now", yoursOnly: "No tasks right now. Your requests are in My requests.",
    fromRequest: "From your request: ", fromPlan: (title: string) => `From plan: ${title}`, fromNotes: "From project notes", byManager: "Made by the manager",
  },
  {
    one: "tugas menunggu tim", many: "tugas menunggu tim", waiting: "menunggu tim", inProgress: (n) => `${fmtInt(n)} sedang dikerjakan`, queued: "Kosong",
    finished: (name) => (name ? `${name} selesai` : "Selesai"), see: (said) => `${said}. Cek apakah hasilnya sesuai permintaan Anda.`, checks: (said) => `${said}. Manager sedang memeriksanya.`,
    done: "Selesai", cancelled: "Dibatalkan", ended: (word, ms) => `${word} ${fmtDuration(Math.max(ms, MINUTE_MS))} lalu`, none: "Belum ada tugas. Tugas muncul saat manager ini merencanakan pekerjaan.",
    upNext: (name) => (name ? `Berikutnya untuk ${name}` : "Berikutnya"), stuck: (why) => (why ? `Macet: ${why}` : "Macet. Buka untuk melihat sebabnya."),
    working: (name) => (name ? `${name} sedang mengerjakannya` : "Sedang ada yang mengerjakan"), all: "Lihat semua tugas", list: "tugas", filter: "Saring tugas", more: "Lainnya",
    failed: (why) => `Tugas yang selesai tidak bisa dimuat: ${why}`,
    sections: { stuck: "Macet", check: "Perlu dicek", doing: "Berjalan", next: "Berikutnya", done: "Selesai" },
    made: { askedAgo: (span) => `Dibuat ${span} lalu`, askedYesterday: (time) => `Dibuat kemarin ${time}`, askedOn: (date, span) => `Dibuat ${date} · ${span} lalu` },
    timeUsed: (used, usual) => `${fmtInt(used)} dari sekitar ${fmtInt(usual)} mnt`,
    open: "Buka", resumed: "Kembali ke tim.",
    noneNow: "Belum ada tugas", yoursOnly: "Belum ada tugas sekarang. Permintaan Anda ada di My requests.",
    fromRequest: "Dari permintaan: ", fromPlan: (title) => `Dari plan: ${title}`, fromNotes: "Dari catatan proyek", byManager: "Dibuat manager",
  },
);
