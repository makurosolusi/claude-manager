// What the project timeline says, in both languages, and the sentences built from it. Pure.
import { taskRef } from "../../tasks/tasks.types.ts";
import type { TimelineBar, TimelineMark, TimelineState } from "../../tasks/timeline.types.ts";
import { words } from "../../lang/lang.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt } from "./format.ts";
import { percentOf } from "./gantt.bar.ts";
import { REQUEST_TONE, REQUEST_WORDS, stateWord } from "./requests.words.ts";
import { timeZone } from "./requests.store.ts";

export const TIMELINE_WORDS = words(
  {
    scale: { hour: "Hour", day: "Day", week: "Week", month: "Month" }, scaleLabel: "Time scale",
    columns: { no: "No.", name: "Name", start: "Start", end: "End", status: "Status", who: "Who" },
    openAll: "Open all", closeAll: "Close all", resize: "Resize table", resizeHint: "Drag to resize, double-click to reset",
    closePane: "Close details", history: "History",
    barEarlier: (name: string) => `Go to the bar earlier: ${name}`, barLater: (name: string) => `Go to the bar later: ${name}`,
    fullScreen: "Full screen", exitFullScreen: "Exit full screen",
    notStarted: "Not started", notFinished: "Not finished", startUnknown: "Start of work not recorded",
    percentDone: (n: number) => `${fmtInt(n)}% done`, by: (who: string) => `By ${who}`,
    waitsFor: (tasks: string) => `Waits for ${tasks}`,
    previous: "Earlier", next: "Later", today: "Back to today", now: "Now",
    unknown: "Not recorded",
    marks: { sent_back: "Sent back", put_off: "Put off", decision: "Decision", finished: "Finished", cancelled: "Dropped" },
    list: "Timeline", legend: "Colours and icons",
    steps: (name: string) => `Steps: ${name}`, moreSteps: (n: number) => `${fmtInt(n)} more ${n === 1 ? "step" : "steps"} not shown`,
    noSteps: "No steps recorded.",
    moreChanges: (n: number) => `${fmtInt(n)} more ${n === 1 ? "change" : "changes"}`, fewerChanges: "Show fewer",
    changesOf: (action: string, name: string) => `${action}: ${name}`,
    startedOn: (date: string) => `Started ${date}`,
    piece: (state: string, from: string, to: string) => `${state} from ${from} to ${to}`,
    untilNow: "now", asked: "Asked", unchanged: "Nothing changed in this range",
    more: "Show more", countsOpened: "The numbers above count the opened projects.",
    empty: "Nothing happened here in this range.",
    failed: "Couldn't load the timeline.",
    notRecorded: "Past approvals and chat failures are not recorded.",
    since: (date: string) => `History exists since ${date}.`,
    created: "Created", openProject: "Open project", openProjectNamed: (name: string) => `Open project ${name}`,
    counts: (first: string, asked: number, finished: number, open: number) => `${first} ${fmtInt(asked)} · Finished ${fmtInt(finished)} · Still open ${fmtInt(open)}`,
  },
  {
    scale: { hour: "Jam", day: "Hari", week: "Minggu", month: "Bulan" }, scaleLabel: "Skala waktu",
    columns: { no: "No.", name: "Nama", start: "Mulai", end: "Selesai", status: "Status", who: "Siapa" },
    openAll: "Buka semua", closeAll: "Tutup semua", resize: "Ubah lebar tabel", resizeHint: "Seret untuk mengubah ukuran, klik dua kali untuk atur ulang",
    closePane: "Tutup rincian", history: "Riwayat",
    barEarlier: (name) => `Ke batang yang lebih awal: ${name}`, barLater: (name) => `Ke batang yang lebih akhir: ${name}`,
    fullScreen: "Layar penuh", exitFullScreen: "Keluar dari layar penuh",
    notStarted: "Belum mulai", notFinished: "Belum selesai", startUnknown: "Awal pengerjaan tidak tercatat",
    percentDone: (n) => `${fmtInt(n)}% selesai`, by: (who) => `Oleh ${who}`,
    waitsFor: (tasks) => `Menunggu ${tasks}`,
    previous: "Sebelumnya", next: "Sesudahnya", today: "Kembali ke hari ini", now: "Sekarang",
    unknown: "Tidak tercatat",
    marks: { sent_back: "Dikembalikan", put_off: "Ditunda", decision: "Keputusan", finished: "Selesai", cancelled: "Dihentikan" },
    list: "Timeline", legend: "Arti warna dan ikon",
    steps: (name) => `Langkah: ${name}`, moreSteps: (n) => `${fmtInt(n)} langkah lain tidak ditampilkan`,
    noSteps: "Tidak ada langkah yang tercatat.",
    moreChanges: (n) => `${fmtInt(n)} perubahan lain`, fewerChanges: "Tampilkan lebih sedikit",
    changesOf: (action, name) => `${action}: ${name}`,
    startedOn: (date) => `Mulai ${date}`,
    piece: (state, from, to) => `${state} dari ${from} sampai ${to}`,
    untilNow: "sekarang", asked: "Diminta", unchanged: "Tidak ada perubahan pada rentang ini",
    more: "Tampilkan lebih banyak", countsOpened: "Angka di atas dihitung dari proyek yang dibuka.",
    empty: "Tidak ada kejadian pada rentang ini.",
    failed: "Timeline tidak bisa dimuat.",
    notRecorded: "Persetujuan dan kegagalan chat yang sudah lewat tidak tercatat.",
    since: (date) => `Riwayat ada sejak ${date}.`,
    created: "Dibuat", openProject: "Buka proyek", openProjectNamed: (name) => `Buka proyek ${name}`,
    counts: (first, asked, finished, open) => `${first} ${fmtInt(asked)} · Selesai ${fmtInt(finished)} · Belum selesai ${fmtInt(open)}`,
  },
);

export const timelineStateWord = (state: TimelineState): string => (state === "unknown" ? TIMELINE_WORDS().unknown : REQUEST_WORDS().state[state]);
export const timelineTone = (state: TimelineState): ToneKey => (state === "unknown" ? "neutral" : REQUEST_TONE[state]);
/** The state now, in the list's words: done work also says whether it was double-checked, his check reads as its row's sentence. */
export const barStateWord = ({ state, unverified, checked, yourCheck }: Pick<TimelineBar, "state" | "unverified" | "checked" | "yourCheck">): string => {
  if (state === "unknown") return timelineStateWord(state);
  if (state === "checking" && yourCheck) return REQUEST_WORDS().sentence.checking(!!unverified);
  return stateWord({ state, unverified: !!unverified, checked: !!checked });
};

const formatted = (ms: number, options: Intl.DateTimeFormatOptions): string => new Intl.DateTimeFormat(REQUEST_WORDS().locale, { timeZone: timeZone(), ...options }).format(ms);
export const shortDay = (ms: number): string => formatted(ms, { day: "numeric", month: "short" });
export const longDay = (ms: number): string => formatted(ms, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
/** "06:30" in both languages, as `clockAt` writes it: Indonesian's own locale would give "06.30", so it is always en-GB. */
export const timeOf = (ms: number): string => new Intl.DateTimeFormat("en-GB", { timeZone: timeZone(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);
const dayTime = (ms: number): string => `${shortDay(ms)} ${timeOf(ms)}`;

export const markText = (m: TimelineMark): string => `${TIMELINE_WORDS().marks[m.kind]} ${dayTime(m.at)}`;

export const waitsText = ({ waitingOn }: Pick<TimelineBar, "waitingOn">): string | null =>
  waitingOn?.length ? TIMELINE_WORDS().waitsFor(waitingOn.map(taskRef).join(", ")) : null;

/** A bar said aloud: its name, the state now, what it waits for, every stretch with its times, and every mark. */
export function barText(name: string, bar: TimelineBar): string {
  const t = TIMELINE_WORDS();
  const pieces = bar.pieces.map((p) => t.piece(timelineStateWord(p.state), dayTime(p.from), p.to === null ? t.untilNow : dayTime(p.to)));
  const percent = percentOf(bar);
  const facts = [...(percent === null ? [] : [t.percentDone(percent)]), ...(bar.who ? [t.by(bar.who.role)] : [])];
  const waits = waitsText(bar);
  return [name, barStateWord(bar), ...(waits ? [waits] : []), ...facts, ...pieces, ...bar.marks.map(markText)].join(". ");
}
