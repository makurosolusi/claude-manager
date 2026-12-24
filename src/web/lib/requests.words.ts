// What "Your requests" says, in both languages. Pure.
import type { JourneyEvent } from "../../board/journey.types.ts";
import type { RequestRow, RequestState } from "../../tasks/requests.types.ts";
import type { ToneKey } from "./color.tokens.ts";
import { fmtInt } from "./format.ts";
import { words } from "../../lang/lang.ts";

export const REQUEST_WORDS = words(
  {
    locale: "en-GB", today: "Today", yesterday: "Yesterday",
    requests: (n: number) => `${fmtInt(n)} ${n === 1 ? "request" : "requests"}`, done: (n: number) => `${fmtInt(n)} done`,
    running: (n: number) => `${fmtInt(n)} running`, waiting: (n: number) => `${fmtInt(n)} waiting for you`,
    earlier: (n: number) => `${fmtInt(n)} still open from earlier days`, talks: (n: number) => `${fmtInt(n)} ${n === 1 ? "question or talk" : "questions and talks"}`,
    older: "Show older", loading: "Loading…", retry: "Try again", ask: "Ask", askAbout: (name: string) => `Ask about ${name}`,
    asked: "You asked", stepsOf: (done: number, total: number) => `${fmtInt(done)} of ${fmtInt(total)}`,
    failed: "Couldn't load your requests.", detailFailed: "Couldn't load the details.", list: "your requests",
    empty: "No requests yet. What you ask in the chat appears here.",
    open: (n: number) => `${fmtInt(n)} open`,
    state: {
      working: "Working", waiting: "Waiting for you", done: "Done", stuck: "Stuck", paused: "Paused", next: "Up next",
      received: "Received", checking: "Being checked", cancelled: "Stopped", later: "Put off", kept: "Kept for later",
    },
    checked: "done, checked", unchecked: "done, not double-checked",
    say: {
      done: (what: string) => `Done: ${what}`, checking: (what: string) => `Done, being checked: ${what}`,
      bounced: (what: string) => `Sent back to fix: ${what}`, stuck: (what: string) => `Stuck: ${what}`,
      started: (who: string, what: string) => `${who} started: ${what}`,
    },
    who: { Checker: "Checker", Builder: "Builder", Helper: "Helper" },
  },
  {
    locale: "id-ID", today: "Hari ini", yesterday: "Kemarin",
    requests: (n) => `${fmtInt(n)} permintaan`, done: (n) => `${fmtInt(n)} selesai`,
    running: (n) => `${fmtInt(n)} berjalan`, waiting: (n) => `${fmtInt(n)} menunggu Anda`,
    earlier: (n) => `${fmtInt(n)} dari hari sebelumnya belum selesai`, talks: (n) => `${fmtInt(n)} pertanyaan dan obrolan`,
    older: "Tampilkan yang lebih lama", loading: "Memuat…", retry: "Coba lagi", ask: "Tanya", askAbout: (name) => `Tanya tentang ${name}`,
    asked: "Anda meminta", stepsOf: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)}`,
    failed: "Permintaan Anda tidak bisa dimuat.", detailFailed: "Rinciannya tidak bisa dimuat.", list: "permintaan Anda",
    empty: "Belum ada permintaan. Yang Anda minta di chat muncul di sini.",
    open: (n) => `${fmtInt(n)} belum selesai`,
    state: {
      working: "Bekerja", waiting: "Menunggu Anda", done: "Selesai", stuck: "Macet", paused: "Dijeda", next: "Berikutnya",
      received: "Diterima", checking: "Sedang diperiksa", cancelled: "Dibatalkan", later: "Ditunda", kept: "Disimpan",
    },
    checked: "selesai, sudah diperiksa", unchecked: "selesai, belum diperiksa ulang",
    say: {
      done: (what) => `Selesai: ${what}`, checking: (what) => `Selesai, sedang diperiksa: ${what}`,
      bounced: (what) => `Dikembalikan untuk diperbaiki: ${what}`, stuck: (what) => `Macet: ${what}`,
      started: (who, what) => `${who} mulai: ${what}`,
    },
    who: { Checker: "Pemeriksa", Builder: "Pembangun", Helper: "Pembantu" },
  },
);

export const REQUEST_TONE: Record<RequestState, ToneKey> = {
  working: "info", checking: "info", waiting: "warning", done: "success", stuck: "danger",
  paused: "neutral", next: "neutral", received: "neutral", cancelled: "neutral", later: "neutral", kept: "neutral",
};

export const stateWord = (r: Pick<RequestRow, "state" | "unverified" | "checked">): string => {
  const t = REQUEST_WORDS();
  if (r.state !== "done") return t.state[r.state];
  return r.unverified ? t.unchecked : r.checked ? t.checked : t.state.done;
};

/** An event in the page's language; the host's English sentence when it sends no key this page knows. */
export function sayText(e: Pick<JourneyEvent, "text" | "say">): string {
  const { say, who } = REQUEST_WORDS();
  const what = e.say?.what;
  if (what === undefined) return e.text;
  const key = e.say!.key;
  if (key === "done" || key === "checking" || key === "bounced" || key === "stuck") return say[key](what);
  if (key === "started") {
    const name = e.say!.who ?? "Helper";
    return say.started(who[name as keyof typeof who] ?? name, what);
  }
  return e.text;
}
