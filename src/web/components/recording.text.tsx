import { memo, useCallback, useEffect, useMemo, useReducer, useRef, useState, type MouseEvent } from "react";
import { Check, ChevronDown, ChevronUp, Copy, Download, LoaderCircle, LocateFixed, Pencil, Play, Search } from "lucide-react";
import { clockOf, fullText, gapText, textLines } from "../../notes/notes.rec.lines.ts";
import { REC_FIX_MAX, type RecDetail, type RecSource } from "../../notes/notes.rec.types.ts";
import type { SpokenPassage } from "../../notes/notes.types.ts";
import type { SaidMark } from "@/components/notes.editor.entry.ts";
import { saveAs } from "@/components/people.file.tsx";
import { factsOf, NO_WORDS, REC_HIDDEN, writtenOf, type PlayerState } from "@/components/recording.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { useLang } from "@/lib/lang.use.ts";
import { Z } from "@/lib/layers.ts";
import { fmtRecTime, tracksOf } from "@/lib/rec.cut.ts";
import { matchParts } from "@/lib/telegram.history.client.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// The original text of a note: what was heard in its recording and what the owner spoke into it. It never changes; a correction stands beside it.

interface PartRow { key: string; n: number; at: number; text: string; start: number; ms: number; playable: boolean }
/** One line on screen. `start` and `ms` place it on the time line of the recording; `playable` says there is audio to hear. */
export type TextRow =
  /** `original`: only on a line the owner corrected, what was heard. */
  | (PartRow & { kind: "text"; original?: string })
  | (PartRow & { kind: "missing" })
  | { kind: "gap"; key: string; text: string }
  | { kind: "spoken"; key: string; at: number; text: string };

/** The line of segment `n`, and of passage `n` spoken into the note; both count from 1. */
export const partKey = (n: number): string => `part-${n}`;
export const spokenKey = (n: number): string => `spoken-${n}`;
/** The line an address names (`atOf`): "12" is segment 12, "v2" is passage 2. */
export const lineKey = (line: string): string => (line.startsWith("v") ? spokenKey(Number(line.slice(1))) : partKey(Number(line)));

const FAILED = "This part could not be written.";

/** The recording's lines, then the passages spoken into the note. Parts that are not written yet are left out. */
export function textRows(detail: RecDetail | null, spoken: readonly SpokenPassage[] = []): TextRow[] {
  const rows: TextRow[] = [];
  if (detail) {
    const { audio, segs } = detail.recording;
    const tracks = tracksOf(segs);
    for (const l of textLines(detail.recording)) {
      if (l.kind === "gap") { rows.push({ kind: "gap", key: `gap-${l.from}`, text: gapText(l) }); continue; }
      const t = tracks[l.n - 1]!;
      if (l.kind === "missing" && t.seg.state !== "failed") continue;
      const part = { key: partKey(l.n), n: l.n, at: l.at, start: t.start, ms: t.ms, playable: audio === "kept" && t.seg.bytes > 0 && t.ms > 0 };
      rows.push(l.kind === "text" ? { ...part, kind: "text", text: l.text, original: l.original } : { ...part, kind: "missing", text: FAILED });
    }
  }
  return [...rows, ...spoken.map((s, i): TextRow => ({ kind: "spoken", key: spokenKey(i + 1), at: s.at, text: s.text }))];
}

const QUOTE_CHARS = 120;
/** The time each bullet of the summary was said at, for the button behind it: its first source that has words. */
export function saidOf(rows: readonly TextRow[], sources: readonly RecSource[] = []): SaidMark[] {
  const parts = new Map(rows.flatMap((r) => (r.kind === "text" ? [[r.n, r] as const] : [])));
  return sources.flatMap(({ text, segs }) => {
    const row = segs.map((n) => parts.get(n)).find((r) => r !== undefined);
    if (!row) return [];
    const quote = row.text.length > QUOTE_CHARS ? `${row.text.slice(0, QUOTE_CHARS).trimEnd()}…` : row.text;
    return [{ text, n: row.n, label: `about ${fmtRecTime(row.start)}`, title: quote }];
  });
}

/** The line that holds `pos` of the recording; null in a silent part. */
export const rowAt = (rows: readonly TextRow[], pos: number): string | null =>
  rows.find((r) => (r.kind === "text" || r.kind === "missing") && pos >= r.start && pos < r.start + r.ms)?.key ?? null;

/** "14:02" today, else with the day: "22 Dec, 14:02". */
const spokenAt = (at: number, now: number): string =>
  (new Date(at).toDateString() === new Date(now).toDateString() ? clockOf(at) : `${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${clockOf(at)}`);

/** The whole original text for Copy and Download, with the time of each part. */
export function originalText(detail: RecDetail | null, spoken: readonly SpokenPassage[] = []): string {
  return [detail ? fullText(detail.recording) : "", ...spoken.map((s) => `${new Date(s.at).toLocaleDateString()} ${clockOf(s.at)} ${s.text}`)].filter(Boolean).join("\n\n");
}

const NAME_MAX = 80;
/** A file name for the original text of the note `title`. */
export const textFileName = (title: string): string =>
  `${title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ").replace(/\s+/g, " ").replace(/^[. ]+/, "").trim().slice(0, NAME_MAX).trim() || "Original text"}.txt`;

// --- search inside

export interface TextHit { key: string; nth: number }
/** Every place `q` stands in the words that were heard, in reading order. */
export const hitsOf = (rows: readonly TextRow[], q: string): TextHit[] =>
  (q.trim() ? rows.filter((r) => r.kind === "text" || r.kind === "spoken").flatMap((r) => matchParts(r.text, q).filter((p) => p.hit).map((_, nth) => ({ key: r.key, nth }))) : []);

export interface TextFind { query: string; setQuery: (q: string) => void; hits: readonly TextHit[]; at: number; step: (by: 1 | -1) => void }
export function useTextFind(rows: readonly TextRow[]): TextFind {
  const [query, setText] = useState("");
  const [index, setIndex] = useState(0);
  const hits = useMemo(() => hitsOf(rows, query), [rows, query]);
  const at = Math.min(index, Math.max(0, hits.length - 1));
  return {
    query, hits, at,
    setQuery: (q) => { setText(q); setIndex(0); },
    step: (by) => { if (hits.length) setIndex((at + by + hits.length) % hits.length); },
  };
}

const SAID_MS = 2000;
/** The tools of the original text, in the row above it: search, Copy and Download. */
export function TextTools({ find, text, title }: { find: TextFind; /** Read when he asks for it. */ text: () => string; title: string }) {
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (!said?.ok) return; const t = setTimeout(() => setSaid(null), SAID_MS); return () => clearTimeout(t); }, [said]);
  const searching = !!find.query.trim();
  const count = !searching ? "" : find.hits.length ? `${find.at + 1} of ${find.hits.length}` : "No matches";
  const copy = () => navigator.clipboard.writeText(text()).then(() => setSaid({ ok: true, text: "Copied" }), (e: unknown) => setSaid({ ok: false, text: `Could not copy: ${e instanceof Error ? e.message : String(e)}` }));
  const wide = "hidden @lg/note:inline";
  const button = cn("px-2 max-sm:min-w-11 max-sm:px-0 @lg/note:px-2.5", searching && "max-sm:hidden");
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="relative min-w-0 flex-1 @lg/note:max-w-80">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={find.query} onChange={(e) => find.setQuery(e.target.value)} placeholder="Search in the text" aria-label="Search in the original text"
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); find.step(e.shiftKey ? -1 : 1); } else if (e.key === "Escape" && find.query) { e.preventDefault(); e.stopPropagation(); find.setQuery(""); } }}
          className={cn("h-8 pl-8 max-sm:min-h-10", searching && "pr-20")} />
        <span role="status" className={cn("absolute top-1/2 -translate-y-1/2 text-meta tabular-nums text-muted-foreground", "pointer-events-none right-7")}>{count}</span>
      </div>
      {searching && <>
        <IconButton label="Previous match" disabled={!find.hits.length} onClick={() => find.step(-1)}><ChevronUp aria-hidden className="size-4" /></IconButton>
        <IconButton label="Next match" disabled={!find.hits.length} onClick={() => find.step(1)}><ChevronDown aria-hidden className="size-4" /></IconButton>
      </>}
      <span className="ml-auto" />
      <Button size="sm" variant="ghost" className={button} title="Copy the original text" aria-label="Copy the original text" onClick={() => void copy()}>{said?.ok ? <Check aria-hidden className="text-ok" /> : <Copy aria-hidden />}<span className={wide}>{said?.ok ? "Copied" : "Copy"}</span></Button>
      <Button size="sm" variant="ghost" className={button} title="Download as a text file" aria-label="Download as a text file" onClick={() => saveAs(new Blob([text()]), textFileName(title))}><Download aria-hidden /><span className={wide}>Download</span></Button>
      <span role="status" className={said && !said.ok ? "text-meta text-tone-danger-fg" : "sr-only"}>{said?.text}</span>
    </div>
  );
}

// --- fixing a misheard line

/** Where the correction of one line stands. `draft`: what he has typed, null when the field is closed. */
export interface FixState { draft: string | null; busy: boolean; error: string | null }
export type FixEvent = { type: "edit"; text: string } | { type: "send" } | { type: "failed"; why: string } | { type: "close" };
export const NO_FIX: FixState = { draft: null, busy: false, error: null };
/** The typed text only goes when the field closes: saved, or given up by the owner. */
export function fixStep(s: FixState, e: FixEvent): FixState {
  switch (e.type) {
    case "edit": return { ...s, draft: e.text, error: null };
    case "send": return { ...s, busy: true, error: null };
    case "failed": return { ...s, busy: false, error: e.why };
    case "close": return NO_FIX;
  }
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
/** What to store for a line that should read `draft`: `text` null takes the correction back, no answer means nothing to store. */
export function fixText(row: TextRow, draft: string): { text: string | null } | null {
  const text = oneLine(draft);
  if (row.kind !== "text" || !text || text === oneLine(row.text)) return null;
  return { text: row.original !== undefined && text === oneLine(row.original) ? null : text };
}

const SMALL = "focus-ring rounded-sm underline-offset-4 hover:text-foreground hover:underline disabled:opacity-50 max-sm:min-h-touch max-sm:px-1";

interface HeardProps {
  row: Extract<TextRow, { kind: "text" }>;
  /** Plays from this line; undefined without audio. */
  onPlay?: () => void;
  q: string;
  on: number;
  onFix?: (n: number, text: string | null) => Promise<void>;
  /** He starts to edit: nothing may scroll the line away. */
  onEdit: () => void;
  /** What he has typed and not saved, by line; it outlives this component, which goes with its tab. */
  drafts?: Map<string, string>;
}
/** The words of one line, with "Fix this line" and, once corrected, the way back to what was heard. */
function Heard({ row, onPlay, q, on, onFix, onEdit, drafts }: HeardProps) {
  const [fix, step] = useReducer(fixStep, NO_FIX, (s) => ({ ...s, draft: (onFix && drafts?.get(row.key)) ?? null }));
  const [original, setOriginal] = useState(false);
  const marked = useRef(false); // text was selected when the press began: this click only lets it go
  const field = useRef<HTMLTextAreaElement>(null), pencil = useRef<HTMLButtonElement>(null);
  const editing = fix.draft !== null, was = useRef(editing);
  useEffect(() => {
    if (editing) { const el = field.current!; el.focus({ preventScroll: true }); el.setSelectionRange(el.value.length, el.value.length); } else if (was.current) pencil.current?.focus({ preventScroll: true });
    was.current = editing;
  }, [editing]);

  const at = fmtRecTime(row.start);
  const edit = (text: string) => { drafts?.set(row.key, text); step({ type: "edit", text }); };
  const close = () => { drafts?.delete(row.key); step({ type: "close" }); };
  const send = async (text: string | null) => {
    if (!onFix || fix.busy) return;
    step({ type: "send" });
    try { await onFix(row.n, text); close(); setOriginal(false); pencil.current?.focus({ preventScroll: true }); } catch (e) { step({ type: "failed", why: whyFailed(e) }); }
  };
  const save = () => { if (!fix.draft?.trim()) return; const out = fixText(row, fix.draft); if (out) void send(out.text); else close(); };
  const selected = () => { const s = getSelection(); return !!s && !s.isCollapsed; };
  const play = (e: MouseEvent) => { if (e.detail > 1 || marked.current || selected()) return; onPlay?.(); };
  return (
    <>
      <div className="min-w-0 flex-1">
        {fix.draft !== null
          ? <div className="flex flex-col gap-1.5 pb-1">
              <textarea ref={field} rows={1} value={fix.draft} readOnly={fix.busy} maxLength={REC_FIX_MAX} aria-label={`Correct the line at ${at}`} onChange={(e) => edit(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") { e.preventDefault(); save(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!fix.busy) close(); }
                }}
                className="field-sizing-content w-full resize-none rounded-md border border-input bg-background px-2 py-1 text-[0.9375rem] leading-7 focus-ring max-sm:text-base" />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="xs" className="max-sm:min-h-touch max-sm:px-4" disabled={fix.busy || !fix.draft.trim()} onClick={save}>{fix.busy ? "Saving…" : "Save"}</Button>
                <Button size="xs" variant="ghost" className="max-sm:min-h-touch max-sm:px-4" disabled={fix.busy} onClick={close}>Cancel</Button>
              </div>
            </div>
          : <p onMouseDown={() => { marked.current = selected(); }} onClick={onPlay && play} className={cn("text-[0.9375rem] leading-7 [overflow-wrap:anywhere]", onPlay && "cursor-pointer")}><Words text={row.text} q={q} on={on} /></p>}
        {row.original !== undefined && !editing && <>
          <div className="flex flex-wrap items-center gap-x-3 text-meta text-muted-foreground">
            <span>corrected</span>
            <button type="button" aria-expanded={original} onClick={() => setOriginal((v) => !v)} className={SMALL}>{original ? "Hide original" : "Show original"}</button>
            {onFix && <button type="button" disabled={fix.busy} title="Take the correction back" onClick={() => void send(null)} className={SMALL}>Undo</button>}
          </div>
          {original && <p className="mt-1 border-l-2 pl-2 text-sm text-muted-foreground [overflow-wrap:anywhere]"><span className="sr-only">Heard as: </span>{row.original}</p>}
        </>}
        {fix.error !== null && <p role="alert" className="text-sm break-words text-tone-danger-fg">{editing ? "Not saved. Your text is still here." : "Not taken back."} {fix.error}</p>}
      </div>
      {onFix && !editing && (
        <button ref={pencil} type="button" aria-label={`Fix this line, ${at}`} title="Fix this line" onClick={() => { onEdit(); edit(row.text); }}
          className="focus-ring-inset inline-flex size-7 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:-my-1 max-sm:-mr-2 max-sm:size-touch [@media(hover:hover)_and_(min-width:40rem)]:opacity-0 [@media(hover:hover)]:group-hover/line:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100"><Pencil aria-hidden className="size-3.5" /></button>
      )}
    </>
  );
}

// --- the lines

const HIT = "rounded-[2px] bg-tone-warning-bg text-foreground";
const HIT_ON = "rounded-[2px] bg-tone-warning text-white dark:text-background";
/** `text` with the search matches marked; match number `on` is the one he is at. */
function Words({ text, q, on }: { text: string; q: string; on: number }) {
  let nth = -1;
  return <>{matchParts(text, q).map((p, i) => {
    if (!p.hit) return p.text;
    nth++;
    return <mark key={i} data-on={nth === on ? "" : undefined} className={nth === on ? HIT_ON : HIT}>{p.text}</mark>;
  })}</>;
}

/** Rows far off screen skip layout and paint, as in the chat; three hours are about 300 lines. */
const ROW = "[content-visibility:auto] [contain-intrinsic-size:auto_64px]";
const TIME = "w-16 flex-none text-meta leading-7 tabular-nums";

interface LineProps extends Pick<HeardProps, "q" | "on" | "onFix" | "onEdit" | "drafts"> {
  row: TextRow;
  isCurrent: boolean;
  /** He was just brought to this line. */
  isTarget: boolean;
  onPlay: (ms: number) => void;
  /** Set when "Try again" can work. */
  onRetry?: () => void;
}
const TARGET = "bg-tone-warning-bg hover:bg-tone-warning-bg";
const Line = memo(function Line({ row, isCurrent, isTarget, q, on, onPlay, onRetry, onFix, onEdit, drafts }: LineProps) {
  useLang();
  if (row.kind === "gap") return <li data-row={row.key} className="flex items-center gap-3 py-2 text-meta text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{row.text}</li>;
  if (row.kind === "spoken") return (
    <li data-row={row.key} className={cn(ROW, "rounded-md px-2 py-1.5 transition-colors", isTarget && TARGET)}>
      <time dateTime={new Date(row.at).toISOString()} title={new Date(row.at).toLocaleString()} className="text-meta text-muted-foreground tabular-nums">{spokenAt(row.at, Date.now())}</time>
      <p className="text-[0.9375rem] leading-7 whitespace-pre-wrap [overflow-wrap:anywhere]"><Words text={row.text} q={q} on={on} /></p>
    </li>
  );
  const at = fmtRecTime(row.start);
  const said = `Said at ${clockOf(row.at)}`;
  return (
    <li data-row={row.key} aria-current={isCurrent ? "true" : undefined}
      className={cn(ROW, "group/line flex min-w-0 items-start gap-1 rounded-md border-l-2 border-transparent py-1 pr-2 pl-1.5 transition-colors", row.playable && "hover:bg-surface-hover", isCurrent && "border-tone-info-fg bg-tone-info-bg hover:bg-tone-info-bg", isTarget && TARGET)}>
      {row.playable
        ? <button type="button" aria-label={`Play from ${at}`} title={said} onClick={() => onPlay(row.start)} className={cn(TIME, "focus-ring inline-flex items-center gap-1 rounded-sm text-primary underline-offset-4 hover:underline max-sm:-my-2 max-sm:min-h-touch")}><Play aria-hidden className="size-2.5 flex-none fill-current" />{at}</button>
        : <span title={said} className={cn(TIME, "pl-3.5 text-muted-foreground")}>{at}</span>}
      {row.kind === "missing"
        ? <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 text-sm leading-7 text-muted-foreground"><span>{row.text}</span>{onRetry && <Button size="xs" variant="outline" title="Writes every part that failed" onClick={onRetry}>Try again</Button>}</div>
        : <Heard row={row} onPlay={row.playable ? () => onPlay(row.start) : undefined} q={q} on={on} onFix={onFix} onEdit={onEdit} drafts={drafts} />}
    </li>
  );
});

/** What stands here while there is no line to show; null when there will be none to wait for. */
export function noTextYet(d: RecDetail): string {
  switch (d.recording.state) {
    case "recording": case "paused": return "The original text appears here after Stop.";
    case "held": return "Nothing is written yet. Choose Write the text above to get it.";
    case "waiting": return "Nothing is written yet. The audio is saved.";
    case "writing": return "The first words appear here soon.";
    default: return NO_WORDS;
  }
}

/** A jump by the page itself: scroll events until then are not the owner's. */
const OWN_SCROLL_MS = 900;
/** How long the line he was brought to stays marked. */
const TARGET_MS = 3000;
const reduced = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;

interface Props {
  detail: RecDetail | null;
  /** The recording could not be read. */
  error: string | null;
  /** True for a recorded note; else this is what the owner spoke into the note. */
  recorded: boolean;
  spoken: readonly SpokenPassage[] | undefined;
  rows: readonly TextRow[];
  player: PlayerState;
  find: TextFind;
  /** Privacy mode is on. */
  hidden: boolean;
  readOnly: boolean;
  busy: boolean;
  onRetry: () => void;
  /** Corrects the line of segment `n` (null: takes the correction back); undefined: lines can't be fixed. */
  onFix?: (n: number, text: string | null) => Promise<void>;
  drafts?: Map<string, string>;
  /** The line to bring him to, once it is there; `onArrived` says it was done. */
  goTo?: string | null;
  onArrived?: () => void;
}

/** The original text, line by line. It follows the playback until the owner scrolls, and "Back to now" follows again. */
export function OriginalText({ detail, error, recorded, spoken, rows, player, find, hidden, readOnly, busy, onRetry, onFix, drafts, goTo = null, onArrived }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const own = useRef(0);
  const [following, setFollowing] = useState(true);
  const [target, setTarget] = useState<string | null>(null);
  const live = useRef({ player, onRetry, onArrived });
  live.current = { player, onRetry, onArrived };
  const stay = useCallback(() => setFollowing(false), []);
  const onPlay = useCallback((ms: number) => { setFollowing(true); live.current.player.seek(ms, true); }, []);
  const retry = useCallback(() => live.current.onRetry(), []);
  const current = player.playing || player.pos > 0 ? rowAt(rows, player.pos) : null;
  const hit = find.hits[find.at];

  const reveal = useCallback((el: Element | null | undefined) => {
    if (!el) return;
    own.current = Date.now() + OWN_SCROLL_MS;
    const far = Math.abs(el.getBoundingClientRect().top) > 2 * innerHeight; // a long glide past hundreds of lines says nothing
    el.scrollIntoView({ block: "center", behavior: far || reduced() ? "auto" : "smooth" });
  }, []);
  const rowEl = (key: string) => box.current?.querySelector(`[data-row="${key}"]`);

  useEffect(() => { if (player.playing) setFollowing(true); }, [player.playing]);
  useEffect(() => { if (following && player.playing && current) reveal(rowEl(current)); }, [following, player.playing, current, reveal]);
  useEffect(() => {
    if (!hit) return;
    setFollowing(false);
    reveal(rowEl(hit.key)?.querySelector("mark[data-on]") ?? rowEl(hit.key));
  }, [hit?.key, hit?.nth, find.query, reveal]); // eslint-disable-line react-hooks/exhaustive-deps -- the place of the hit, not its object
  useEffect(() => {
    const el = goTo && rowEl(goTo);
    if (!el) return; // the recording is still being read
    // A key on a time button brought him here: that button is hidden now, so the focus goes on in the line.
    if (document.activeElement?.closest(".note-said")) el.querySelector("button")?.focus({ preventScroll: true });
    setFollowing(false);
    setTarget(goTo);
    reveal(el);
    live.current.onArrived?.();
  }, [goTo, rows, reveal]);
  useEffect(() => { if (!target) return; const t = setTimeout(() => setTarget(null), TARGET_MS); return () => clearTimeout(t); }, [target]);
  useEffect(() => {
    if (!player.playing) return;
    const holds = (t: EventTarget | null) => t instanceof Node && (t === document || (t.contains(box.current) ?? false));
    const hand = () => { own.current = 0; };
    const scrolled = (e: Event) => { if (holds(e.target) && Date.now() > own.current) setFollowing(false); };
    addEventListener("wheel", hand, { passive: true, capture: true });
    addEventListener("touchmove", hand, { passive: true, capture: true });
    document.addEventListener("scroll", scrolled, { passive: true, capture: true });
    return () => { removeEventListener("wheel", hand, true); removeEventListener("touchmove", hand, true); document.removeEventListener("scroll", scrolled, true); };
  }, [player.playing]);

  if (hidden) return <p className="py-6 text-sm text-muted-foreground">{recorded ? REC_HIDDEN : "What you said is hidden in privacy mode."}</p>;
  if (recorded && !detail) return error ? <p role="alert" className="py-6 text-sm text-tone-danger-fg">The original text could not be read: {error}</p> : <Skeleton label="Loading the original text" className="h-40" />;
  const heard = rows.filter((r) => r.kind !== "spoken"), said = rows.filter((r) => r.kind === "spoken");
  const words = heard.some((r) => r.kind !== "gap");
  const writing = detail?.recording.state === "writing" ? writtenOf(detail) : null;
  const canRetry = detail?.recording.state === "ready" && detail.recording.audio === "kept" && !readOnly && !busy;
  const line = (r: TextRow) => <Line key={r.key} row={r} isCurrent={r.key === current} isTarget={r.key === target} onFix={onFix} onEdit={stay} drafts={drafts} q={r.kind === "missing" ? "" : find.query} on={hit?.key === r.key ? hit.nth : -1} onPlay={onPlay} onRetry={canRetry ? retry : undefined} />;
  return (
    <div ref={box} className="flex min-w-0 max-w-[80ch] flex-col gap-3">
      <p className="px-2 text-meta text-muted-foreground">{recorded ? "What was heard, part by part. Changing the summary never changes this text." : "What you said, as it was heard. Changing the note never changes this text."}</p>
      {detail && (words ? <ol aria-label="Heard in the recording" className="flex flex-col gap-0.5">{heard.map(line)}</ol> : <p className="px-2 py-6 text-sm text-muted-foreground">{noTextYet(detail)}</p>)}
      {writing && <p className="flex items-center gap-2 px-2 text-sm text-muted-foreground"><LoaderCircle aria-hidden className="size-4 flex-none motion-safe:animate-spin" />{writing.written} of {writing.parts} parts written</p>}
      {said.length > 0 && <section aria-label="Spoken into the note" className={cn("flex flex-col gap-1", recorded && "border-t pt-3")}>
        {recorded && <h3 className="px-2 text-ui font-medium">Spoken into the note</h3>}
        <ol className="flex flex-col gap-1">{said.map(line)}</ol>
      </section>}
      {!recorded && !spoken?.length && <p className="px-2 py-6 text-sm text-muted-foreground">Nothing is kept here yet.</p>}
      {detail && words && <p className="px-2 text-meta text-muted-foreground tabular-nums">{factsOf(detail)}</p>}
      {player.playing && !following && (
        <div className={cn("pointer-events-none sticky bottom-4 flex justify-center", Z.raised)}>
          <Button size="sm" className="pointer-events-auto rounded-full shadow-floating" onClick={() => setFollowing(true)}><LocateFixed aria-hidden />Back to now</Button>
        </div>
      )}
    </div>
  );
}
