// Locate: scroll the chat to the message or tool call that showed an image, loading earlier pages of the transcript until it is there.
import { useCallback, useEffect, useRef, useState } from "react";
import { messageAnchor } from "@/components/approval.parts.tsx";
import { words } from "../../lang/lang.ts";
import { focusRow, revealFound, revealQuote, revealReply, ROWS, type FoundTarget, type QuoteTarget, type ReplyTarget } from "./chat.found.ts";
import { parseHash, withParams } from "./hash.route.ts";
import { jumpToTool } from "./shells.view.ts";
import { focusedTopic, focusTopic } from "./topic.focus.ts";

/**
 * What to show: what showed an image, an owner's message (its uuid) or a tool call (its id), a message the search found, or one
 * replied to. `none`: a jump that has nothing to show, so only the note says why.
 */
export type LocateTarget = { kind: "user" | "tool"; uuid: string } | ({ kind: "said" } & FoundTarget) | ({ kind: "quote" } & QuoteTarget) | ({ kind: "msg" } & ReplyTarget) | { kind: "none"; why: "missing" | "failed" };

/** Most earlier pages Locate loads before it gives up; a found message may stand far further back than an image he just saw. */
export const LOCATE_MAX_PAGES = 20;
export const FOUND_MAX_PAGES = 100;
/** The text the chat shows when Locate gave up. */
const SAY = words(
  { image: "Could not find this image in the chat.", message: "Could not bring up that message. It is further back in this chat.", quote: "Could not find what you quoted. It is no longer shown in this chat.", reply: "That message is not in this chat's history. It may be from before the chat was cleared.", failed: "Could not load earlier messages. Press it again to retry.", missing: "Could not find where this was talked about in this chat.", lookup: "Could not look up where this was talked about. Press it again to retry." },
  { image: "Gambar ini tidak ditemukan di chat.", message: "Pesan itu tidak bisa ditampilkan. Letaknya lebih jauh ke belakang di chat ini.", quote: "Kutipan Anda tidak ditemukan. Sudah tidak tampil di chat ini.", reply: "Pesan itu tidak ada di riwayat chat ini. Mungkin dari sebelum chat dikosongkan.", failed: "Pesan sebelumnya gagal dimuat. Tekan lagi untuk mencoba ulang.", missing: "Pembicaraan soal ini tidak ditemukan di chat ini.", lookup: "Pembicaraan soal ini gagal dicari. Tekan lagi untuk mencoba ulang." },
);
const HIGHLIGHT_MS = 2000;
const LOCATE_RE = /^(user|tool):(.{1,200})$/;
const SAID_RE = /^said:([\w:-]{1,80})\/([\w:-]{0,80})\/(.{1,200})$/;

const NONE_RE = /^none:(missing|failed)$/;

const QUOTE_RE = /^quote:([\w:-]{1,80})\/([\s\S]{1,400})$/;

const MSG_RE = /^msg:([A-Za-z0-9_-]{1,80})(?:~([1-9]\d{0,8}))?(?:\/([\s\S]{0,400}))?$/;

/** `?locate=` value of a link that opens a chat at an image, a found message, what a question quoted or a message replied to. */
export const locateParam = (t: LocateTarget): string => (t.kind === "none" ? `none:${t.why}` : t.kind === "msg" ? `msg:${t.id}${t.task ? `~${t.task}` : ""}/${t.words.slice(0, 400)}` : t.kind === "quote" ? `quote:${t.asked}/${t.words}` : t.kind === "said" ? `said:${t.message}/${t.near ?? ""}/${t.words}` : `${t.kind}:${t.uuid}`);
/** The target in a `?locate=` value, or null when it is not one. */
export function parseLocate(text: string | null | undefined): LocateTarget | null {
  const n = text ? NONE_RE.exec(text) : null;
  if (n) return { kind: "none", why: n[1] as "missing" | "failed" };
  const r = text ? MSG_RE.exec(text) : null;
  if (r) return { kind: "msg", id: r[1]!, words: r[3] ?? "", ...(r[2] && { task: Number(r[2]) }) };
  const s = text ? SAID_RE.exec(text) : null;
  if (s) return { kind: "said", message: s[1]!, near: s[2] || null, words: s[3]! };
  const q = text ? QUOTE_RE.exec(text) : null;
  if (q) return { kind: "quote", asked: q[1]!, words: q[2]! };
  const m = text ? LOCATE_RE.exec(text) : null;
  return m ? { kind: m[1] as "user" | "tool", uuid: m[2]! } : null;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Scrolls to an owner's message and flashes a ring on it; false when it is not on the page. */
function revealMessage(uuid: string): boolean {
  const row = document.getElementById(messageAnchor(uuid));
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
  row.classList.add("ring-2", "ring-ring");
  setTimeout(() => row.classList.remove("ring-2", "ring-ring"), HIGHLIGHT_MS);
  return true;
}

/** Shows the target if the page has it. */
export const revealTarget = async (t: LocateTarget): Promise<boolean> => (t.kind === "msg" ? revealReply(t) : t.kind === "said" ? revealFound(t) : t.kind === "quote" ? revealQuote(t) : t.kind === "tool" ? jumpToTool(t.uuid) : t.kind === "user" && revealMessage(t.uuid));
const twoFrames = () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));

export interface LocateDeps { reveal: (t: LocateTarget) => Promise<boolean>; settle: () => Promise<void>; /** True once a newer jump took over. */ stale?: () => boolean }

/** What asking for an earlier page gave: true one came in, false there is none before, "failed" it could not be fetched. */
export type Loaded = boolean | "failed";
/** How a jump ended: true it is shown, false it is not there to show, "failed" a page did not load, "stopped" a newer jump took over. */
export type Located = Loaded | "stopped";

/**
 * Shows the target, loading one earlier page at a time until it is on the page, the start of the chat is reached, or
 * LOCATE_MAX_PAGES (FOUND_MAX_PAGES) pages were read.
 */
export async function locateImage(t: LocateTarget, loadEarlier: () => Promise<Loaded>, d: LocateDeps = { reveal: revealTarget, settle: twoFrames }): Promise<Located> {
  const most = t.kind === "said" || t.kind === "quote" || t.kind === "msg" ? FOUND_MAX_PAGES : LOCATE_MAX_PAGES;
  for (let page = 0; ; page++) {
    if (d.stale?.()) return "stopped";
    if (await d.reveal(t)) return true;
    if (page >= most) return false;
    const got = await loadEarlier();
    if (got !== true) return got;
    // The page renders the new messages a frame or two after the state update.
    await d.settle();
  }
}

/** `locateImage`, but a message replied to may be hidden by the task filter, so that goes first. */
export async function jumpTo(t: LocateTarget, chat: string | null, loadEarlier: () => Promise<Loaded>, d: LocateDeps = { reveal: revealTarget, settle: twoFrames }): Promise<Located> {
  if (t.kind === "msg" && chat && focusedTopic(chat) !== null) {
    focusTopic(chat, null);
    await d.settle();
  }
  return locateImage(t, loadEarlier, d);
}

/** Where he was reading: a row and how far below the top of the chat's scroll box it stood. */
export interface Place { chat: string | null; row: string; top: number }
const boxOf = (row: Element | null | undefined) => row?.closest(".overflow-y-auto") ?? null;

export function placeNow(chat: string | null): Place | null {
  const rows = [...document.querySelectorAll(ROWS)];
  const box = boxOf(rows[0]);
  if (!box) return null;
  const top = box.getBoundingClientRect().top;
  const row = rows.find((r) => r.id && r.getBoundingClientRect().bottom > top);
  return row ? { chat, row: row.id, top: row.getBoundingClientRect().top - top } : null;
}

export async function returnTo(p: Place, settle: () => Promise<void> = twoFrames): Promise<void> {
  const row = document.getElementById(p.row);
  const box = boxOf(row);
  if (!row || !box) return;
  // Rows off screen only have a guessed height until drawn, so the place is taken again once they are.
  for (let i = 0; i < 3; i++) {
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - p.top;
    await settle();
  }
  focusRow(row);
}

/** Several jumps in a row lead back to where the first one started. */
export const firstPlace = (held: Place | null, from: Place): Place => (held && held.chat === from.chat ? held : from);

/** A jump asked for on the chat's own page: the address carries it without a history entry, so one Back still leaves the chat. */
export function askLocate(t: LocateTarget): void {
  history.replaceState(history.state, "", withParams(parseHash(location.hash), { locate: locateParam(t) }));
  dispatchEvent(new Event("hashchange"));
}

/** The `?locate=` of the page's link, removed from the address so a reload or Back does not jump again. */
function takeLocateParam(): LocateTarget | null {
  const route = parseHash(location.hash);
  const t = parseLocate(route.params.get("locate"));
  if (route.params.has("locate")) history.replaceState(history.state, "", withParams(route, { locate: undefined }));
  return t;
}

/**
 * Locate for one chat: `locate` runs it (the Files card's Show in chat), and a link's `?locate=` runs once `ready` (loaded, and
 * no earlier page loading). `note` says so when the image was not found; `back` (after a jump from a quote) returns to where he
 * was, and `clearNote` drops both.
 */
export function useChatLocate(loadEarlier: () => Promise<Loaded>, ready: boolean) {
  const [note, setNote] = useState<string | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const load = useRef(loadEarlier);
  load.current = loadEarlier;
  /** The number of the newest jump: an older one stops without a word. */
  const latest = useRef(0);
  const locate = useCallback((t: LocateTarget) => {
    const mine = ++latest.current;
    const stale = () => mine !== latest.current;
    setNote(null);
    if (t.kind === "none") return setNote(SAY()[t.why === "failed" ? "lookup" : "missing"]);
    const gone = SAY()[t.kind === "said" ? "message" : t.kind === "quote" ? "quote" : t.kind === "msg" ? "reply" : "image"];
    const chat = parseHash(location.hash).params.get("chat");
    const from = t.kind === "msg" || t.kind === "quote" ? placeNow(chat) : null;
    jumpTo(t, chat, () => load.current(), { reveal: revealTarget, settle: twoFrames, stale }).then(
      (found) => {
        if (stale()) return;
        if (found !== true) setNote(found === "failed" ? SAY().failed : gone);
        else if (from) setPlace((held) => firstPlace(held, from));
      },
      (e: unknown) => { if (!stale()) setNote(`${SAY().failed} (${(e as Error).message})`); },
    );
  }, []);
  const asked = useRef<LocateTarget | null | undefined>(undefined);
  const isReady = useRef(ready);
  isReady.current = ready;
  const run = useCallback(() => {
    if (!isReady.current || !asked.current) return;
    const t = asked.current;
    asked.current = null;
    locate(t);
  }, [locate]);
  useEffect(() => {
    if (asked.current === undefined) asked.current = takeLocateParam();
    run();
  }, [ready, run]);
  // A link into the chat that is already open changes only the address.
  useEffect(() => {
    const chat = parseHash(location.hash).params.get("chat");
    const on = () => { const t = parseHash(location.hash).params.get("chat") === chat ? takeLocateParam() : null; if (t) { asked.current = t; run(); } };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, [run]);
  const clearNote = () => { setNote(null); setPlace(null); };
  const back = place && place.chat === parseHash(location.hash).params.get("chat") ? () => { clearNote(); void returnTo(place); } : null;
  return { locate, note, back, clearNote };
}
