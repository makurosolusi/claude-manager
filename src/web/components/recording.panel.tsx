import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle, Mic, Pause, Play, ScrollText, Trash2 } from "lucide-react";
import { clockOf, gapText, textLines } from "../../notes/notes.rec.lines.ts";
import type { RecDetail } from "../../notes/notes.rec.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtUsd, plural } from "@/lib/format.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import type { OpenNote } from "@/lib/notes.open.use.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { deleteAudio, recordingOf, retryRecording, segmentBlob } from "@/lib/rec.client.ts";
import { fmtRecTime, tracksOf, type RecTrack } from "@/lib/rec.cut.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// The recording of an open note: player and state above the text (RecordingHead), the timed full text below it (RecordingText).

const POLL_MS = 3000;
const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
/** One arrow key press on the position; Home, End and the page keys work as in any slider. */
const SEEK_STEP_MS = 5000;
const STEP_KEYS: Readonly<Record<string, 1 | -1>> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

export interface RecordingState {
  detail: RecDetail | null;
  error: string | null;
  busy: boolean;
  refresh: () => void;
  /** Runs a change of the recording, then reads it again. */
  act: (fn: () => Promise<unknown>) => void;
}

const isRunning = (d: RecDetail): boolean => d.recording.state === "recording" || d.recording.state === "paused";

/** What tells that the host wrote a new summary into the note. */
const summaryMark = (d: RecDetail): string => `${d.recording.summary.state}:${d.recording.summary.hash}`;

/** The recording of note `id` (null: it has none), read every 3 s until it is ready. A summary that lands loads the note again, but never over unsaved typing. */
export function useRecording(id: string | null, open: Pick<OpenNote, "save" | "reload">): RecordingState {
  const [state, setState] = useState<{ id: string | null; detail: RecDetail | null; error: string | null }>({ id: null, detail: null, error: null });
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [landed, setLanded] = useState(false);
  const mark = useRef<{ id: string; text: string } | null>(null);
  const detail = state.id === id ? state.detail : null;
  const ready = detail?.recording.state === "ready";
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!id) return;
    let live = true;
    const load = () => recordingOf(id).then((d) => {
      if (!live) return;
      const text = summaryMark(d);
      if (mark.current?.id === id && mark.current.text !== text && d.recording.summary.state === "done") setLanded(true);
      mark.current = { id, text };
      setState({ id, detail: d, error: null });
    }, (e: unknown) => { if (live) setState((s) => ({ id, detail: s.id === id ? s.detail : null, error: whyFailed(e) })); });
    void load();
    const stop = ready ? null : startVisiblePoll(load, POLL_MS);
    return () => { live = false; stop?.(); };
  }, [id, ready, tick]);
  useEffect(() => setLanded(false), [id]);
  useEffect(() => {
    if (!landed || open.save !== "saved") return;
    setLanded(false);
    open.reload().catch((e: unknown) => setState((s) => ({ ...s, error: `The summary is written, but the note could not be read again: ${whyFailed(e)}` })));
  }, [landed, open.save]); // eslint-disable-line react-hooks/exhaustive-deps -- reload is stable per note

  const act = useCallback((fn: () => Promise<unknown>) => {
    setBusy(true);
    fn().then(refresh, (e: unknown) => setState((s) => ({ ...s, error: whyFailed(e) }))).finally(() => setBusy(false));
  }, [refresh]);
  return { detail, error: state.id === id ? state.error : null, busy, refresh, act };
}

// --- the player

export interface PlayerState {
  tracks: RecTrack[];
  total: number;
  pos: number;
  playing: boolean;
  loading: boolean;
  speed: number;
  error: string | null;
  toggle: () => void;
  /** Goes to `ms` of the whole recording; `play` also starts it. */
  seek: (ms: number, play?: boolean) => void;
  setSpeed: (v: number) => void;
}

/** The track that holds `ms` of the whole recording (the last one from its end on). */
export const trackAt = (tracks: readonly RecTrack[], ms: number): number => {
  const i = tracks.findIndex((t) => ms < t.start + t.ms);
  return i < 0 ? tracks.length - 1 : i;
};

/** Plays the segments in order as one recording. Holds the audio of the segment that plays and of the next one, and lets go of the rest. */
export function usePlayer(detail: RecDetail | null): PlayerState {
  const note = detail?.recording.note ?? null;
  // A recording that goes on again takes the controls away, so its audio must stop too.
  const kept = detail?.recording.audio === "kept" && !isRunning(detail);
  const segs = detail?.recording.segs;
  const tracks = useMemo(() => (segs && kept ? tracksOf(segs).filter((t) => t.seg.bytes > 0 && t.ms > 0) : []), [segs, kept]);
  const last = tracks.at(-1);
  const [view, setView] = useState({ pos: 0, playing: false, loading: false, error: null as string | null });
  const [speed, setSpeedState] = useState(1);
  const patch = (p: Partial<typeof view>) => setView((v) => ({ ...v, ...p }));
  const cur = useRef({ tracks, speed, audio: null as HTMLAudioElement | null, run: 0, urls: new Map<number, Promise<string>>() });
  cur.current.tracks = tracks;

  /** The blob URL of segment `n`, fetched once while it is held. */
  const urlOf = (n: number): Promise<string> => {
    const { urls } = cur.current;
    let url = urls.get(n);
    if (!url) {
      url = segmentBlob(note!, n).then((b) => URL.createObjectURL(b));
      urls.set(n, url);
      url.catch(() => urls.delete(n)); // the next try fetches it again; who asked shows the error
    }
    return url;
  };
  const release = (keep: readonly number[]) => {
    for (const [n, url] of cur.current.urls) {
      if (keep.includes(n)) continue;
      cur.current.urls.delete(n);
      url.then((u) => URL.revokeObjectURL(u), () => undefined); // a failed fetch made no URL
    }
  };

  const load = async (i: number, offset: number, play: boolean): Promise<void> => {
    const c = cur.current;
    const t = c.tracks[i];
    if (!t || !note) return;
    const run = ++c.run;
    c.audio?.pause();
    patch({ pos: t.start + offset, loading: true, error: null, playing: play });
    try {
      const next = c.tracks[i + 1]?.seg.n;
      release(next === undefined ? [t.seg.n] : [t.seg.n, next]);
      const url = await urlOf(t.seg.n);
      if (run !== c.run) return;
      const audio = (c.audio ??= new Audio());
      audio.src = url;
      audio.defaultPlaybackRate = audio.playbackRate = c.speed;
      audio.currentTime = (t.skip + offset) / 1000;
      audio.ontimeupdate = () => { if (run === c.run && !audio.seeking) patch({ pos: Math.min(t.start + t.ms, Math.max(t.start, t.start + audio.currentTime * 1000 - t.skip)) }); };
      audio.onended = () => {
        if (run !== c.run) return;
        if (i + 1 < c.tracks.length) void load(i + 1, 0, true);
        else patch({ playing: false, pos: t.start + t.ms });
      };
      if (play) await audio.play();
      if (run !== c.run) return;
      patch({ loading: false });
      if (next !== undefined) urlOf(next).catch(() => undefined); // only fetched ahead: when it is needed it is fetched again and its error shows
    } catch (e) {
      if (run === c.run) patch({ loading: false, playing: false, error: `This part could not be played: ${whyFailed(e)}` });
    }
  };
  useEffect(() => {
    const c = cur.current;
    return () => { // another note, or the audio was deleted
      c.run++;
      if (c.audio) { c.audio.pause(); c.audio.removeAttribute("src"); c.audio = null; }
      release([]);
      setView({ pos: 0, playing: false, loading: false, error: null });
    };
  }, [note, kept]); // eslint-disable-line react-hooks/exhaustive-deps -- release only uses the ref

  const seek = (ms: number, play = view.playing) => {
    const i = trackAt(tracks, ms);
    const t = tracks[i];
    if (!t) return;
    const offset = Math.min(Math.max(0, ms - t.start), t.ms);
    void load(i, offset, play);
  };
  return {
    tracks, total: last ? last.start + last.ms : 0, ...view, speed, seek,
    toggle: () => {
      if (!view.playing) { seek(last && view.pos >= last.start + last.ms ? 0 : view.pos, true); return; }
      cur.current.run++;
      cur.current.audio?.pause();
      patch({ playing: false, loading: false });
    },
    setSpeed: (v) => { cur.current.speed = v; setSpeedState(v); if (cur.current.audio) cur.current.audio.playbackRate = v; },
  };
}

function Player({ p }: { p: PlayerState }) {
  const time = `${fmtRecTime(p.pos)} of ${fmtRecTime(p.total)}`;
  return (
    <div role="group" aria-label="Player" className="flex min-w-0 items-center gap-2 sm:gap-3">
      <Button variant="outline" className="size-11 flex-none rounded-full p-0 has-[>svg]:px-0" aria-label={p.playing ? "Pause" : "Play"} onClick={p.toggle}>
        {p.loading ? <LoaderCircle aria-hidden className="motion-safe:animate-spin" /> : p.playing ? <Pause aria-hidden className="fill-current" /> : <Play aria-hidden className="fill-current" />}
      </Button>
      <input type="range" min={0} max={Math.ceil(p.total / 1000)} step={1} value={Math.round(p.pos / 1000)} aria-label="Position" aria-valuetext={time} onChange={(e) => p.seek(Number(e.target.value) * 1000)}
        onKeyDown={(e) => { const by = STEP_KEYS[e.key]; if (by) { e.preventDefault(); p.seek(Math.min(Math.max(0, p.pos + by * SEEK_STEP_MS), p.total)); } }}
        className="focus-ring h-11 min-w-0 flex-1 cursor-pointer rounded-md accent-primary sm:h-hit" />
      <span className="flex-none text-meta tabular-nums text-muted-foreground max-sm:flex max-sm:flex-col max-sm:items-end" aria-hidden><span>{fmtRecTime(p.pos)}</span><span className="max-sm:hidden"> / </span><span>{fmtRecTime(p.total)}</span></span>
      <Select label="Speed" className="w-20 flex-none" value={p.speed} onChange={(e) => p.setSpeed(Number(e.target.value))}>
        {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
      </Select>
    </div>
  );
}

// --- the state of the text and the summary

interface Notice { text: ReactNode; work?: boolean; action?: { label: string; what: "text" | "summary"; overCap?: boolean; disabled?: boolean } }

const KEY_LINK = <a href={SPEECH_SETTINGS_HREF} className="focus-ring rounded-sm underline underline-offset-2">Settings › Voice</a>;

/** What the note says about the state of its recording; empty when all is done. */
export function noticesOf(d: RecDetail): Notice[] {
  const { state, why, segs, summary, audio } = d.recording;
  const parts = segs.filter((s) => s.bytes > 0);
  const failed = parts.filter((s) => s.state === "failed").length;
  switch (state) {
    case "recording": case "paused": return [{ text: "This recording is still running. The text and the summary come after Stop." }];
    case "held": return d.price
      ? [{ text: `This project is private. Writing the text sends the audio to ${d.price.provider} and the text to Claude.`, action: { label: "Write the text", what: "text" } }]
      : [{ text: <>This project is private, so nothing was sent. To get the text, first add an OpenAI or OpenRouter key in {KEY_LINK}.</>, action: { label: "Write the text", what: "text", disabled: true } }];
    case "writing": return [{ work: true, text: `Writing the text: ${parts.filter((s) => s.state !== "new").length} of ${plural(parts.length, "part")}` }];
    case "summarising": return [{ work: true, text: "Writing the summary…" }];
    case "waiting":
      if (why === "no-key") return [{ text: <>The audio is saved. Add an OpenAI or OpenRouter key in {KEY_LINK} and the text starts by itself.</> }];
      if (why === "cap") return [{ text: "The audio is saved. The monthly limit for speech is reached, so the text waits.", action: { label: "Write it anyway", what: "text", overCap: true } }];
      return [{ text: "The audio is saved. The text could not be written yet; it is tried again every 5 minutes.", action: { label: "Try again", what: "text" } }];
    case "ready": {
      const out: Notice[] = [];
      if (!parts.some((s) => s.state !== "silent")) return [{ text: "No words were heard in this recording." }];
      if (failed) out.push(audio === "kept"
        ? { text: `${plural(failed, "part")} could not be written. The audio is saved.`, action: { label: "Try again", what: "text" } }
        : { text: `${plural(failed, "part")} ${failed === 1 ? "has" : "have"} no text, and the audio is deleted.` });
      if (why === "too-long") out.push({ text: "The text is too long for a summary. The full text is below." });
      else if (summary.state === "failed") out.push({ text: "The summary could not be written. The full text is below.", action: { label: "Try again", what: "summary" } });
      return out;
    }
  }
}

/** True when "Write the summary again" can work: everything is done and there is text. */
export const canRewrite = (d: RecDetail | null): boolean => d?.recording.state === "ready" && d.recording.segs.some((s) => !!s.text);

const DONE = new Set(["writing", "waiting", "summarising", "ready"]);
/** "12:04 · 5.2 MB · Text and summary cost $0.06" */
function factsOf(d: RecDetail): string {
  const { recording: r } = d;
  const spent = r.segs.some((s) => s.state === "done") || r.summary.state === "done";
  const cost = !DONE.has(r.state) || !spent ? null : d.usd === null ? "Cost unknown" : `Text and summary cost ${fmtUsd(d.usd)}`;
  return [fmtRecTime(d.seconds * 1000), r.audio === "deleted" ? "Audio deleted" : d.bytes > 0 ? fmtBytes(d.bytes) : null, cost].filter(Boolean).join(" · ");
}

interface HeadProps { rec: RecordingState; player: PlayerState; readOnly: boolean; /** Privacy mode is on: voices and words stay off the screen. */ hidden?: boolean }
/** Above the note's text: the player, how far the text is, and "Delete audio". */
export function RecordingHead({ rec, player, readOnly, hidden }: HeadProps) {
  const [asking, setAsking] = useState(false);
  const { detail: d, error } = rec;
  if (hidden) return <p className="text-sm text-muted-foreground">The recording is hidden in privacy mode.</p>;
  if (!d) return error ? <p role="alert" className="text-sm text-tone-danger-fg">The recording could not be read: {error}</p> : <Skeleton label="Loading the recording" className="h-24" />;
  const { note, audio, segs } = d.recording;
  const running = isRunning(d);
  const unwritten = segs.some((s) => s.state === "new" && s.bytes > 0);
  return (
    <section aria-label="Recording of this note" className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="flex items-center gap-1.5 text-ui font-medium"><Mic aria-hidden className="size-4 text-muted-foreground" />Recording</h2>
        <span className="text-meta text-muted-foreground tabular-nums">{factsOf(d)}</span>
        {audio === "kept" && !running && d.bytes > 0 && (
          <Button size="sm" variant="ghost" disabled={readOnly || rec.busy} className="ml-auto text-muted-foreground" onClick={() => setAsking(true)}><Trash2 aria-hidden />Delete audio</Button>
        )}
      </div>
      {player.tracks.length > 0 && <Player p={player} />}
      {player.error && <p role="alert" className="text-sm break-words text-tone-danger-fg">{player.error}</p>}
      <div role="status" className="flex flex-col gap-1 empty:hidden">
        {noticesOf(d).map((n, i) => (
          <div key={i} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <p className="flex min-w-0 items-center gap-2">{n.work && <LoaderCircle aria-hidden className="size-4 flex-none text-muted-foreground motion-safe:animate-spin" />}<span className="min-w-0">{n.text}</span></p>
            {n.action && <Button size="sm" variant="outline" disabled={readOnly || rec.busy || n.action.disabled}
              onClick={() => { const { what, overCap } = n.action!; rec.act(() => retryRecording(note, { what, ...(overCap ? { overCap } : {}) })); }}>{n.action.label}</Button>}
          </div>
        ))}
      </div>
      {error && !running && <p role="alert" className="text-sm break-words text-tone-danger-fg">{error}</p>}
      <ConfirmDialog open={asking} title="Delete audio" destructive confirmLabel="Delete audio" busy={rec.busy}
        body={unwritten ? "Delete the audio? Part of it has no text yet and never will. This can't be undone." : "Delete the audio? The text and summary stay. This can't be undone."}
        onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); rec.act(() => deleteAudio(note)); }} />
    </section>
  );
}

/** Below the note: what was said, a paragraph per segment. A click on its time plays from there. */
export function RecordingText({ detail, player }: { detail: RecDetail | null; player: PlayerState }) {
  if (!detail || !detail.recording.segs.some((s) => s.text || s.state === "failed")) return null;
  const { audio, segs } = detail.recording;
  const tracks = tracksOf(segs);
  return (
    <section aria-label="Full text" className="min-w-0 rounded-lg border bg-card p-3">
      <h2 className="mb-2 flex items-center gap-1.5 text-ui font-medium"><ScrollText aria-hidden className="size-4 text-muted-foreground" />Full text</h2>
      <ol className="flex flex-col gap-2 sm:gap-1">
        {textLines(detail.recording).map((l) => {
          if (l.kind === "gap") return <li key={`gap-${l.from}`} className="py-1 text-meta text-muted-foreground">{gapText(l)}</li>;
          const t = tracks[l.n - 1]!;
          if (l.kind === "missing" && t.seg.state !== "failed") return null; // not written yet: the line above the note says how far it is
          const at = fmtRecTime(t.start);
          const now = player.playing && player.pos >= t.start && player.pos < t.start + t.ms;
          return (
            <li key={l.n} className="flex min-w-0 items-start gap-2 sm:gap-3">
              {audio === "kept" && t.ms > 0
                ? <button type="button" aria-label={`Play from ${at}`} title={`Said at ${clockOf(l.at)}`} onClick={() => player.seek(t.start, true)}
                    className="focus-ring inline-flex min-h-touch w-16 flex-none items-center justify-start gap-1 rounded-sm text-meta text-primary tabular-nums underline-offset-4 hover:underline sm:min-h-6"><Play aria-hidden className="size-2.5 flex-none fill-current" />{at}</button>
                : <span title={`Said at ${clockOf(l.at)}`} className="inline-flex min-h-6 w-16 flex-none items-center text-meta text-muted-foreground tabular-nums max-sm:min-h-touch">{at}</span>}
              <p className={cn("min-w-0 flex-1 text-sm leading-6 [overflow-wrap:anywhere] max-sm:pt-2.5", l.kind === "missing" && "text-muted-foreground", now && "rounded-sm bg-accent")}>
                {l.kind === "text" ? l.text : "This part could not be written."}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
