// What "Your requests" says, in both languages. Pure.
import type { JourneyEvent } from "../../board/journey.types.ts";
import type { RequestDecision, RequestRow, RequestState } from "../../tasks/requests.types.ts";
import { RESULT_CODES, type ResultCode } from "../../tasks/tasks.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtClock, fmtInt } from "./format.ts";
import { FILTERS, type RequestFilter } from "./requests.filter.ts";
import { atManager, DAY_MS, repeats, type RowSentence } from "./requests.smart.ts";
import { dayOf } from "./requests.store.ts";
import { words } from "../../lang/lang.ts";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

export const REQUEST_WORDS = words(
  {
    locale: "en-GB", today: "Today", yesterday: "Yesterday",
    requests: (n: number) => `${fmtInt(n)} ${n === 1 ? "request" : "requests"}`, done: (n: number) => `${fmtInt(n)} done`,
    running: (n: number) => `${fmtInt(n)} running`, waiting: (n: number) => `${fmtInt(n)} waiting for you`,
    toCheck: (n: number) => `${fmtInt(n)} ${n === 1 ? "needs" : "need"} checking`,
    filterLabel: "Filter requests", noMatch: "Nothing here right now.", showAll: "Show all",
    filters: { all: "All", open: "Open", waiting: "Waiting for you", checking: "Needs checking", working: "Working", stuck: "Stuck", idle: "Not moving", held: "Put off", done: "Done", cancelled: "Dropped" },
    earlier: (n: number) => `${fmtInt(n)} still open from earlier days`, talks: (n: number) => `${fmtInt(n)} ${n === 1 ? "question or talk" : "questions and talks"}`,
    older: "Show older", loading: "Loading…", retry: "Try again", ask: "Ask", askAbout: (name: string) => `Ask about ${name}`,
    asked: "You asked", stepsOf: (done: number, total: number) => `${fmtInt(done)} of ${fmtInt(total)} steps`,
    failed: "Couldn't load your requests.", detailFailed: "Couldn't load the details.", list: "your requests",
    empty: "No requests yet. What you ask in the chat appears here.",
    open: (n: number) => `${fmtInt(n)} open`, openOne: "unfinished request", openMany: "unfinished requests",
    state: {
      working: "Working", waiting: "Waiting for you", done: "Done", stuck: "Stuck", paused: "Paused", next: "Up next",
      received: "Received", checking: "Needs checking", cancelled: "Dropped", later: "Put off", kept: "Kept for later",
    },
    checked: "done, checked", unchecked: "done, not double-checked", beingChecked: "Being checked",
    resultLine: (what: string) => `Result: ${what}`,
    span: (n: number, unit: "d" | "h" | "m") => (unit === "d" ? `${fmtInt(n)} ${n === 1 ? "day" : "days"}` : `${fmtInt(n)} ${unit === "h" ? "h" : "min"}`),
    stillFor: (span: string) => `No movement for ${span}`, took: (span: string) => `took ${span}`, tookLabel: (span: string) => `Took ${span}`,
    askedAgo: (span: string) => `Asked ${span} ago`, askedYesterday: (time: string) => `Asked yesterday ${time}`,
    askedOn: (date: string, ago: string) => `Asked ${date} · ${ago} ago`, askedAt: (date: string) => `Asked ${date}`,
    sentence: {
      waiting: (what: string | null) => `Waiting for you: ${what ?? "your answer"}`, stuck: (step: string | null) => (step ? `Stuck: ${step}` : "Stuck"),
      working: (who: string | null, step: string | null) => (who && step ? `${who} is on: ${step}` : "Being worked on"),
      still: (last: string | null) => (last ? `Nobody is on it. Last: ${last}` : "Nobody is on it"),
      checking: (unverified: boolean) => (unverified ? "Finished, for you to check, not double-checked" : "Finished, for you to check"),
      reviewing: "Finished, the manager is checking it",
      turn: "Waiting its turn", turnOf: (pos: number, of: number) => `Waiting its turn, ${fmtInt(pos)} of ${fmtInt(of)}`, paused: "Started, waiting its turn to go on",
      pausedOf: (pos: number, of: number) => `Started, waiting its turn to go on, ${fmtInt(pos)} of ${fmtInt(of)}`,
      received: "Just came in, the manager has not noted it yet",
    },
    dropped: (n: number) => `${fmtInt(n)} dropped`, stopped: { owner: "Dropped by you", manager: "Dropped by the manager", host: "Dropped" }, noReason: "no reason was noted",
    answered: (text: string) => `Answered: ${text}`, noAnswer: "No answer is kept here", openChat: "Open in chat",
    doneOf: (done: number, total: number) => `${fmtInt(done)} of ${fmtInt(total)} done`,
    wishes: "What you want from it", wish: { open: "Open", done: "Done", dropped: "Dropped", moved: "Moved" },
    alsoOpen: "Also open in", otherTasks: (n: number) => `${fmtInt(n)} other ${n === 1 ? "task" : "tasks"}`,
    material: (n: number) => `${fmtInt(n)} ${n === 1 ? "document or note" : "documents and notes"}`,
    addedTo: (added: string, asked: string) => `You added to it ${added} · asked ${asked}`, addedAt: (date: string) => `You added to it ${date}`,
    newRequests: (n: number) => `${fmtInt(n)} new ${n === 1 ? "request" : "requests"}`,
    sections: { newest: "Newest", needs: "Needs you", lying: "Left lying", running: "Working now", check: "Ready to check", next: "Up next", held: "Put off", finished: "Closed" },
    pick: { needs: "Needs you", lying: "Left lying", running: "Working", check: "Ready to check", next: "Up next", held: "Put off", done: "Done", cancelled: "Dropped" },
    order: "Order", smart: "Smart", byDate: "By date",
    answer: "Answer", allDone: "All done", seeAbove: "Waiting for you, see above",
    picture: (at: number, all: number, name: string) => `Picture ${at} of ${all} for ${name}`, pictureDeleted: "This picture was deleted.",
    enlargePicture: (at: number, all: number, name: string) => `Picture ${at} of ${all}, enlarge: ${name}`,
    results: {
      merged: "It's in the app now", checked: "Done and checked", answered: "Your question was answered", finished: "Done, with no note of the result",
      dropped: "Dropped", closed_by_you: "You closed it", dropped_by_you: "You dropped it",
    },
    rename: "Rename", save: "Save", cancel: "Cancel",
    refused: { length: "Use 12 to 120 characters on one line.", words: "Use at least 3 words.", alone: "Name the thing itself, not “it” or “that”." },
    say: {
      done: (what: string) => `Done: ${what}`, checking: (what: string) => `Done, being checked: ${what}`,
      bounced: (what: string) => `Sent back to fix: ${what}`, stuck: (what: string) => `Stuck: ${what}`,
      started: (who: string, what: string) => `${who} started: ${what}`, stepDone: (what: string) => `Step done: ${what}`,
    },
    who: { Checker: "Checker", Builder: "Builder", Helper: "Helper" },
    act: { first: "Do first", later: "Put off", keep: "Keep", continue: "Continue", drop: "Drop", reopen: "Not right yet", accept: "Done" },
    /** The two answers to a step that waits for him to try or check something. */
    step: { done: "It's done", not: "Not yet", saidDone: "Marked done.", saidNot: "The team has it again." },
    actOn: (label: string, name: string) => `${label}: ${name}`, more: "More", moreFor: (name: string) => `More actions: ${name}`,
    tomorrow: "Tomorrow", nextWeek: "Next week", pickDate: "Pick a date", back: "Back", undo: "Undo",
    said: {
      first: "It goes first now.", later: (until: string) => `Put off until ${until}.`, keep: "Kept for later.",
      continue: "The manager has been asked to go on.", drop: "Dropped.", accept: "Closed as done.", reopen: "Opened again.", reopenPointed: "Opened again. Write what is missing.", undone:"Undone.",
      allDone: (n: number) => `Closed ${fmtInt(n)} as done.`, notClosed: (n: number) => `${fmtInt(n)} could not be closed.`,
      finishing: (n: number) => (n === 1 ? "1 helper is still finishing." : `${fmtInt(n)} helpers are still finishing.`),
      renamed: "Renamed.",    },
    changed: "It changed meanwhile; look again.", actFailed: "That didn't work, so nothing changed. Try again.",
    by: { owner: "by you", manager: "by the manager", host: "by itself, on its date" },
    untilWord: (until: string) => `Put off until ${until}`,
    decided: {
      owner: { later: "You put it off", keep: "You kept it for later", continue: "You told the manager to continue", drop: "You dropped it", reopen: "You said it is not right yet", accept: "You accepted the result", undo:"You took back your last decision" },
      manager: { later: "The manager put it off", keep: "The manager kept it for later", continue: "The manager continued it", drop: "The manager dropped it", reopen: "The manager opened it again", accept: "The result was accepted", undo:"The manager took back the last decision" },
      host: { later: "It was put off", keep: "It was kept for later", continue: "It came back on its date", drop: "It was dropped", reopen: "It was opened again", accept: "The result was accepted", undo:"The last decision was taken back" },
    },
    until: (date: string) => `until ${date}`, why: (why: string) => `Why: ${why}`, decisions: "Decisions",
    thoughtAgain: "Thought again", rootCause: "Root cause:", notLoop: "Not a loop:", chance: (percent: number) => `chance ${fmtInt(percent)}%`,
    wayState: { trying: "being tried", worked: "worked", failed: "did not work", open: "not tried" },
    sourceCount: (n: number) => `Sources (${fmtInt(n)})`, linksUnchecked: "The links were not checked: no network at that time.",
    unusualWay: "Unusual way", published: (day: string) => `Published ${day}`,
    nextLabel: "Next:", spent: { next: "the manager tries another of these ways itself.", new: "the manager looks for new ways itself before anything is changed again." },
  },
  {
    locale: "id-ID", today: "Hari ini", yesterday: "Kemarin",
    requests: (n) => `${fmtInt(n)} permintaan`, done: (n) => `${fmtInt(n)} selesai`,
    running: (n) => `${fmtInt(n)} berjalan`, waiting: (n) => `${fmtInt(n)} menunggu Anda`,
    toCheck: (n) => `${fmtInt(n)} perlu diperiksa`,
    filterLabel: "Saring permintaan", noMatch: "Tidak ada yang cocok sekarang.", showAll: "Tampilkan semua",
    filters: { all: "Semua", open: "Belum selesai", waiting: "Menunggu Anda", checking: "Perlu diperiksa", working: "Berjalan", stuck: "Macet", idle: "Belum jalan", held: "Ditunda", done: "Selesai", cancelled: "Dihentikan" },
    earlier: (n) => `${fmtInt(n)} dari hari sebelumnya belum selesai`, talks: (n) => `${fmtInt(n)} pertanyaan dan obrolan`,
    older: "Tampilkan yang lebih lama", loading: "Memuat…", retry: "Coba lagi", ask: "Tanya", askAbout: (name) => `Tanya tentang ${name}`,
    asked: "Anda meminta", stepsOf: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} langkah`,
    failed: "Permintaan Anda tidak bisa dimuat.", detailFailed: "Rinciannya tidak bisa dimuat.", list: "permintaan Anda",
    empty: "Belum ada permintaan. Yang Anda minta di chat muncul di sini.",
    open: (n) => `${fmtInt(n)} belum selesai`, openOne: "permintaan belum selesai", openMany: "permintaan belum selesai",
    state: {
      working: "Bekerja", waiting: "Menunggu Anda", done: "Selesai", stuck: "Macet", paused: "Dijeda", next: "Berikutnya",
      received: "Diterima", checking: "Perlu diperiksa", cancelled: "Dihentikan", later: "Ditunda", kept: "Disimpan dulu",
    },
    checked: "selesai, sudah diperiksa", unchecked: "selesai, belum diperiksa ulang", beingChecked: "Sedang diperiksa",
    resultLine: (what) => `Hasil: ${what}`,
    span: (n, unit) => `${fmtInt(n)} ${unit === "d" ? "hari" : unit === "h" ? "jam" : "mnt"}`,
    stillFor: (span) => `Diam ${span}`, took: (span) => `butuh ${span}`, tookLabel: (span) => `Selesai dalam ${span}`,
    askedAgo: (span) => `Diminta ${span} lalu`, askedYesterday: (time) => `Diminta kemarin ${time}`,
    askedOn: (date, ago) => `Diminta ${date} · ${ago} lalu`, askedAt: (date) => `Diminta ${date}`,
    sentence: {
      waiting: (what) => `Menunggu Anda: ${what ?? "jawaban Anda"}`, stuck: (step) => (step ? `Macet: ${step}` : "Macet"),
      working: (who, step) => (who && step ? `${who} mengerjakan: ${step}` : "Sedang dikerjakan"),
      still: (last) => (last ? `Belum ada yang mengerjakan. Terakhir: ${last}` : "Belum ada yang mengerjakan"),
      checking: (unverified) => (unverified ? "Selesai, tinggal Anda cek, belum diperiksa ulang" : "Selesai, tinggal Anda cek"),
      reviewing: "Selesai, sedang diperiksa manager",
      turn: "Menunggu giliran", turnOf: (pos, of) => `Menunggu giliran, urutan ${fmtInt(pos)} dari ${fmtInt(of)}`, paused: "Sudah dimulai, menunggu giliran dilanjutkan",
      pausedOf: (pos, of) => `Sudah dimulai, menunggu giliran dilanjutkan, urutan ${fmtInt(pos)} dari ${fmtInt(of)}`,
      received: "Baru masuk, manager belum mencatatnya",
    },
    dropped: (n) => `${fmtInt(n)} dihentikan`, stopped: { owner: "Dihentikan oleh Anda", manager: "Dihentikan oleh manager", host: "Dihentikan" }, noReason: "alasannya tidak dicatat",
    answered: (text) => `Dijawab: ${text}`, noAnswer: "Jawabannya tidak tersimpan di sini", openChat: "Buka di chat",
    doneOf: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} selesai`,
    wishes: "Yang Anda inginkan", wish: { open: "Belum", done: "Selesai", dropped: "Tidak dikerjakan", moved: "Dipindah" },
    alsoOpen: "Masih terbuka di", otherTasks: (n) => `${fmtInt(n)} tugas lain`,
    material: (n) => `${fmtInt(n)} dokumen dan catatan`,
    addedTo: (added, asked) => `Anda tambahkan ${added} · diminta ${asked}`, addedAt: (date) => `Anda tambahkan ${date}`,
    newRequests: (n) => `${fmtInt(n)} permintaan baru`,
    sections: { newest: "Terbaru", needs: "Perlu Anda", lying: "Terbengkalai", running: "Sedang berjalan", check: "Siap dicek", next: "Berikutnya", held: "Ditunda", finished: "Ditutup" },
    pick: { needs: "Perlu Anda", lying: "Terbengkalai", running: "Berjalan", check: "Siap dicek", next: "Berikutnya", held: "Ditunda", done: "Selesai", cancelled: "Dihentikan" },
    order: "Urutan", smart: "Smart", byDate: "Per tanggal",
    answer: "Jawab", allDone: "Beres semua", seeAbove: "Menunggu Anda, lihat di atas",
    picture: (at, all, name) => `Gambar ${fmtInt(at)} dari ${fmtInt(all)} untuk ${name}`, pictureDeleted: "Gambar ini sudah dihapus.",
    enlargePicture: (at, all, name) => `Gambar ${fmtInt(at)} dari ${fmtInt(all)}, perbesar: ${name}`,
    results: {
      merged: "Sudah masuk ke aplikasi", checked: "Selesai, sudah diperiksa", answered: "Pertanyaan Anda sudah dijawab", finished: "Selesai, tanpa catatan hasil",
      dropped: "Dihentikan", closed_by_you: "Anda menutupnya", dropped_by_you: "Anda menghentikannya",
    },
    rename: "Ganti judul", save: "Simpan", cancel: "Tidak jadi",
    refused: { length: "Pakai 12 sampai 120 karakter dalam satu baris.", words: "Pakai paling sedikit 3 kata.", alone: "Sebut nama halnya, jangan hanya “itu” atau “ini”." },
    say: {
      done: (what) => `Selesai: ${what}`, checking: (what) => `Selesai, sedang diperiksa: ${what}`,
      bounced: (what) => `Dikembalikan untuk diperbaiki: ${what}`, stuck: (what) => `Macet: ${what}`,
      started: (who, what) => `${who} mulai: ${what}`, stepDone: (what) => `Langkah selesai: ${what}`,
    },
    who: { Checker: "Pemeriksa", Builder: "Pembangun", Helper: "Helper" },
    act: { first: "Dahulukan", later: "Tunda", keep: "Simpan dulu", continue: "Lanjutkan", drop: "Hentikan", reopen: "Belum beres", accept: "Beres" },
    step: { done: "Sudah beres", not: "Belum beres", saidDone: "Ditandai sudah beres.", saidNot: "Tim mengerjakannya lagi." },
    actOn: (label, name) => `${label}: ${name}`, more: "Lainnya", moreFor: (name) => `Tindakan lain: ${name}`,
    tomorrow: "Besok", nextWeek: "Minggu depan", pickDate: "Pilih tanggal", back: "Kembali", undo: "Batalkan",
    said: {
      first: "Sekarang dikerjakan lebih dulu.", later: (until) => `Ditunda sampai ${until}.`, keep: "Disimpan dulu.",
      continue: "Manager diminta melanjutkannya.", drop: "Dihentikan.", accept: "Ditutup sebagai selesai.", reopen: "Dibuka lagi.", reopenPointed: "Dibuka lagi. Tulis apa yang kurang.", undone:"Sudah dibatalkan.",
      allDone: (n) => `${fmtInt(n)} ditutup sebagai selesai.`, notClosed: (n) => `${fmtInt(n)} tidak bisa ditutup.`,
      finishing: (n) => `${fmtInt(n)} agent masih menyelesaikan pekerjaannya.`,
      renamed: "Judul diganti.",    },
    changed: "Sudah berubah sementara itu; coba lihat lagi.", actFailed: "Tidak berhasil, jadi tidak ada yang berubah. Coba lagi.",
    by: { owner: "oleh Anda", manager: "oleh manager", host: "sendiri, pada tanggalnya" },
    untilWord: (until) => `Ditunda sampai ${until}`,
    decided: {
      owner: { later: "Anda menundanya", keep: "Anda menyimpannya dulu", continue: "Anda meminta manager melanjutkan", drop: "Anda menghentikannya", reopen: "Anda bilang belum beres", accept: "Anda menerima hasilnya", undo:"Anda membatalkan keputusan terakhir" },
      manager: { later: "Manager menundanya", keep: "Manager menyimpannya dulu", continue: "Manager melanjutkannya", drop: "Manager menghentikannya", reopen: "Manager membukanya lagi", accept: "Hasilnya diterima", undo:"Manager membatalkan keputusan terakhir" },
      host: { later: "Ditunda", keep: "Disimpan dulu", continue: "Kembali pada tanggalnya", drop: "Dihentikan", reopen: "Dibuka lagi", accept: "Hasilnya diterima", undo:"Keputusan terakhir dibatalkan" },
    },
    until: (date) => `sampai ${date}`, why: (why) => `Alasan: ${why}`, decisions: "Keputusan",
    thoughtAgain: "Dipikir ulang", rootCause: "Akar masalah:", notLoop: "Bukan berputar-putar:", chance: (percent) => `peluang ${fmtInt(percent)}%`,
    wayState: { trying: "sedang dicoba", worked: "berhasil", failed: "tidak berhasil", open: "belum dicoba" },
    sourceCount: (n) => `Sumber (${fmtInt(n)})`, linksUnchecked: "Link-nya belum diperiksa: saat itu tidak ada jaringan.",
    unusualWay: "Cara tak biasa", published: (day) => `Terbit ${day}`,
    nextLabel: "Berikutnya:", spent: { next: "manager sendiri yang mencoba cara lain dari list ini.", new: "manager sendiri yang mencari cara baru, sebelum ada yang diubah lagi." },
  },
);

/** The state filter's chips, one per state with its count ("All" has none). */
export const requestChips = (counts: Record<RequestFilter, number>) => FILTERS.map((f) => ({ value: f, label: REQUEST_WORDS().filters[f], count: f === "all" ? undefined : counts[f] }));

/** "2 Jan" in the page's language. No year: a request is put off a year at most. */
export const dateText = (ms: number): string => new Date(ms).toLocaleDateString(REQUEST_WORDS().locale, { day: "numeric", month: "short" });

/** A held request: "Put off until 2 Jan", or "Kept for later" when it has no date. */
export const heldWord = (until: number | null): string => (until === null ? REQUEST_WORDS().state.kept : REQUEST_WORDS().untilWord(dateText(until)));

/** One decision in plain words: "You put it off until 2 Jan. Why: …". */
export function decisionText(d: { act: RequestDecision["act"] | "undo"; by: RequestDecision["by"]; until?: number; why?: string }): string {
  const t = REQUEST_WORDS();
  const what = `${t.decided[d.by][d.act]}${d.until ? ` ${t.until(dateText(d.until))}` : ""}.`;
  return d.why ? `${what} ${t.why(d.why)}` : what;
}

export const REQUEST_TONE: Record<RequestState, ToneKey> = {
  working: "info", checking: "info", waiting: "warning", done: "success", stuck: "danger",
  paused: "neutral", next: "neutral", received: "neutral", cancelled: "neutral", later: "neutral", kept: "neutral",
};

export const stateWord = (r: Pick<RequestRow, "state" | "unverified" | "checked" | "yourCheck">): string => {
  const t = REQUEST_WORDS();
  if (atManager(r)) return t.beingChecked;
  if (r.state !== "done") return t.state[r.state];
  return r.unverified ? t.unchecked : r.checked ? t.checked : t.state.done;
};

/** What a closed request came to: a code in plain words, else the sentence as sent. Null when the state chip already says it. */
export function resultText(r: Pick<RequestRow, "state" | "unverified" | "checked">, result: string | null | undefined): string | null {
  if (!result) return null;
  if (!(RESULT_CODES as readonly string[]).includes(result)) return result;
  const t = REQUEST_WORDS();
  if (result === "dropped" && r.state === "cancelled") return null;
  if (result === "checked" && stateWord(r) === t.checked) return null;
  return t.results[result as ResultCode];
}

/** Why a new title was refused, from the server's English reason. */
export function renameWhy(reason: string | undefined): string {
  const t = REQUEST_WORDS();
  if (reason?.includes("characters")) return t.refused.length;
  if (reason?.includes("words")) return t.refused.words;
  if (reason?.includes("stand alone")) return t.refused.alone;
  return t.actFailed;
}

/** A length of time in its largest whole unit, at least a minute. */
export function spanText(ms: number): string {
  const { span } = REQUEST_WORDS();
  if (ms >= DAY_MS) return span(Math.floor(ms / DAY_MS), "d");
  if (ms >= HOUR_MS) return span(Math.floor(ms / HOUR_MS), "h");
  return span(Math.max(1, Math.floor(ms / MINUTE_MS)), "m");
}

export const fullDate = (ms: number): string => `${new Date(ms).toLocaleDateString(REQUEST_WORDS().locale, { dateStyle: "full" })}, ${fmtClock(new Date(ms))}`;

/** "Asked 3 h ago", "Asked yesterday 14:03", else the date and how many days ago. `say` words it for another list ("Made …"). */
export function askedText(at: number, now: number, say?: Pick<ReturnType<typeof REQUEST_WORDS>, "askedAgo" | "askedYesterday" | "askedOn">): string {
  const t = { ...REQUEST_WORDS(), ...say };
  if (now - at < DAY_MS) return t.askedAgo(spanText(now - at));
  const days = daysAgo(at, now);
  if (days === 1) return t.askedYesterday(clockText(at));
  return t.askedOn(dateText(at), t.span(days, "d"));
}

/** Calendar days in his time zone: noon to noon is not thrown off by the hour. */
function daysAgo(at: number, now: number): number {
  const noon = (ms: number) => Date.parse(`${dayOf(ms)}T12:00:00Z`);
  return Math.round((noon(now) - noon(at)) / DAY_MS);
}

const clockText = (at: number): string => fmtClock(new Date(at));

/** A request he wrote about again: "You added to it 11:51 · asked 24 Dec". Today a clock time, yesterday with its word, else a date. */
export function addedText(askedAt: number, saidAt: number, now: number): string {
  const t = REQUEST_WORDS();
  const when = (at: number) => {
    const days = daysAgo(at, now);
    return days === 0 ? clockText(at) : days === 1 ? `${t.yesterday.toLowerCase()} ${clockText(at)}` : dateText(at);
  };
  return t.addedTo(when(saidAt), when(askedAt));
}

/** The one sentence of a row: what is happening or whose move it is. */
export function sentenceText(row: RequestRow, kind: RowSentence): string {
  const t = REQUEST_WORDS();
  const say = t.sentence;
  // A step named like its request says nothing the row's name does not.
  const fresh = (what: string | null | undefined): string | null => (what && ![row.title, row.label].some((name) => name && repeats(what, name)) ? what : null);
  const step = fresh(row.next?.what);
  const by = (what: string) => (row.decision ? `${what}, ${t.by[row.decision.by]}` : what);
  switch (kind) {
    case "waiting": return say.waiting(step);
    case "stuck": return say.stuck(step ?? (row.last?.say?.key === "stuck" ? fresh(row.last.say.what) : null));
    case "working": {
      const s = row.last?.say?.key === "started" ? row.last.say : null;
      const name = s?.who ?? "Helper";
      return say.working(s ? (t.who[name as keyof typeof t.who] ?? name) : null, fresh(s?.what));
    }
    case "still": return say.still(row.last && fresh(row.last.say?.what ?? row.last.text) ? sayText(row.last, true) : null);
    case "checking": return say.checking(row.unverified);
    case "reviewing": return say.reviewing;
    case "turn": return row.queue ? say.turnOf(row.queue.pos, row.queue.of) : say.turn;
    case "paused": return row.queue ? say.pausedOf(row.queue.pos, row.queue.of) : say.paused;
    case "later": return by(row.decision?.until ? t.untilWord(dateText(row.decision.until)) : t.state.later);
    case "kept": return by(t.state.kept);
    case "received": return say.received;
    case "cancelled": {
      if (!row.stopped) return by(t.state.cancelled);
      const { by: who, why } = row.stopped;
      // A result the manager wrote says more than the history's reason; a code says nothing of why.
      const reason = who === "manager" && row.result && !(RESULT_CODES as readonly string[]).includes(row.result) ? row.result : why;
      if (reason) return `${t.stopped[who]}: ${reason}`;
      return who === "manager" ? `${t.stopped.manager}, ${t.noReason}` : t.stopped[who];
    }
    case "done": {
      const text = resultText(row, row.result) ?? stateWord(row);
      return text.charAt(0).toUpperCase() + text.slice(1);
    }
  }
}

/** An event in the page's language; the host's English sentence when it sends no key this page knows. On an open request "done" is one step's. */
export function sayText(e: Pick<JourneyEvent, "text" | "say">, onOpenRequest = false): string {
  const { say, who } = REQUEST_WORDS();
  const what = e.say?.what;
  if (what === undefined) return e.text;
  const key = e.say!.key;
  // An empty `what` names the event only: the title stands above it already.
  if (what === "" && key !== "approval") return sayText({ ...e, say: { ...e.say!, what: "\0" } }, onOpenRequest).replace(/:\s*\0$/, "");
  if (key === "done" && onOpenRequest) return say.stepDone(what);
  if (key === "done" || key === "checking" || key === "bounced" || key === "stuck") return say[key](what);
  if (key === "started") {
    const name = e.say!.who ?? "Helper";
    return say.started(who[name as keyof typeof who] ?? name, what);
  }
  return e.text;
}
