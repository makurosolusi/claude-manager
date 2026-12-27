import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pause, Play } from "lucide-react";
import type { RecDetail } from "../../notes/notes.rec.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { RecorderBig, useRecordsHere } from "@/components/recording.wave.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import type { Act } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import type { OpenNote } from "@/lib/notes.open.use.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { deleteAudio, fixLine, recordingOf, retryRecording, segmentBlob } from "@/lib/rec.client.ts";
import { fmtRecTime, tracksOf, type RecTrack } from "@/lib/rec.cut.ts";
import { whyFailed } from "@/lib/workspace.files.ts";

// The recording of an open note: how far its text is (RecordingHead) and its player (RecordingPlayer). What was said is in recording.text.tsx.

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
  /** Corrects segment `n`, or takes its correction back (null); rejects when the host did not take it. */
  fix: (n: number, text: string | null) => Promise<void>;
}

/** `d` with the correction the host stored for segment `n` (null: none), so the line changes without reading all of it again. */
export const withFixed = (d: RecDetail, n: number, fixed: string | null): RecDetail =>
  ({ ...d, recording: { ...d.recording, segs: d.recording.segs.map(({ fixed: old, ...s }) => { const text = s.n === n ? fixed : old; return text ? { ...s, fixed: text } : s; }) } });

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
    open.reload().catch((e: unknown) => setState((s) => ({ ...s, error: SAY().notReloaded(whyFailed(e)) })));
  }, [landed, open.save]); // eslint-disable-line react-hooks/exhaustive-deps -- reload is stable per note

  const act = useCallback((fn: () => Promise<unknown>) => {
    setBusy(true);
    fn().then(refresh, (e: unknown) => setState((s) => ({ ...s, error: whyFailed(e) }))).finally(() => setBusy(false));
  }, [refresh]);
  const fix = useCallback(async (n: number, text: string | null) => {
    if (!id) return;
    const { fixed } = await fixLine(id, n, text);
    setState((s) => (s.id === id && s.detail ? { ...s, detail: withFixed(s.detail, n, fixed) } : s));
  }, [id]);
  return { detail, error: state.id === id ? state.error : null, busy, refresh, act, fix };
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
      if (run === c.run) patch({ loading: false, playing: false, error: SAY().notPlayed(whyFailed(e)) });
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

/** The recording in one row: play, position, time and speed. Nothing without audio. */
export function RecordingPlayer({ p }: { p: PlayerState }) {
  if (p.tracks.length === 0) return null;
  const t = SAY();
  const time = t.time(fmtRecTime(p.pos), fmtRecTime(p.total));
  return (
    <div role="group" aria-label={t.player}className="flex min-w-0 items-center gap-2 rounded-lg bg-card py-1 pr-1.5 pl-1.5 sm:gap-3">
      <Button className="size-9 flex-none rounded-full p-0 has-[>svg]:px-0 max-sm:size-11" aria-label={p.playing ? t.pause : t.play} title={p.playing ? t.pause : t.play} onClick={p.toggle}>
        {p.loading ? <ActMark act="speak" className="text-current" /> :p.playing ? <Pause aria-hidden className="fill-current" /> : <Play aria-hidden className="fill-current" />}
      </Button>
      <input type="range" min={0} max={Math.ceil(p.total / 1000)} step={1} value={Math.round(p.pos / 1000)} aria-label={t.position}aria-valuetext={time} onChange={(e) => p.seek(Number(e.target.value) * 1000)}
        onKeyDown={(e) => { const by = STEP_KEYS[e.key]; if (by) { e.preventDefault(); p.seek(Math.min(Math.max(0, p.pos + by * SEEK_STEP_MS), p.total)); } }}
        className="focus-ring h-11 min-w-0 flex-1 cursor-pointer rounded-md accent-primary sm:h-hit" />
      <span className="flex-none text-meta tabular-nums text-muted-foreground max-sm:flex max-sm:flex-col max-sm:items-end" aria-hidden><span>{fmtRecTime(p.pos)}</span><span className="max-sm:hidden"> / </span><span>{fmtRecTime(p.total)}</span></span>
      <Select label={t.speed}className="w-20 flex-none" value={p.speed} onChange={(e) => p.setSpeed(Number(e.target.value))}>
        {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
      </Select>
    </div>
  );
}

// --- the state of the text and the summary

interface Notice { text: ReactNode; /** The work going on, as its mark. */ work?: Act; action?: { label: string; what: "text" | "summary"; overCap?: boolean; disabled?: boolean } }

const SAY = words(
  {
    hidden: "The recording is hidden in privacy mode.", noWords: "No words were heard in this recording.", voiceLink: "Settings › Voice",
    notPlayed: (why: string) => `This part could not be played: ${why}`, notReloaded: (why: string) => `The summary is written, but the note could not be read again: ${why}`,
    time: (pos: string, total: string) => `${pos} of ${total}`, player: "Player", pause: "Pause", play: "Play", position: "Position", speed: "Speed",
    running: "This recording is still running. The text and the summary come after Stop.",
    heldSend: (provider: string) => `This project is private. Writing the text sends the audio to ${provider} and the text to Claude.`, write: "Write the text",
    heldNoKey: "This project is private, so nothing was sent. To get the text, first add an OpenAI or OpenRouter key in ", end: ".",
    writing: (written: number, parts: number) => `Writing the text: ${written} of ${plural(parts, "part")}`, summarising: "Writing the summary…",
    noKeyBefore: "The audio is saved. Add an OpenAI or OpenRouter key in ", noKeyAfter: " and the text starts by itself.",
    cap: "The audio is saved. The monthly limit for speech is reached, so the text waits.", anyway: "Write it anyway",
    later: "The audio is saved. The text could not be written yet; it is tried again every 5 minutes.", retry: "Try again",
    failedKept: (n: number) => `${plural(n, "part")} could not be written. The audio is saved.`, failedGone: (n: number) => `${plural(n, "part")} ${n === 1 ? "has" : "have"} no text, and the audio is deleted.`,
    tooLong: "The text is too long for a summary. The original text is in its tab.", summaryFailed: "The summary could not be written. The original text is in its tab.",
    costUnknown: "Cost unknown", cost: (usd: string) => `Text and summary cost ${usd}`, audioDeleted: "Audio deleted",
    notRead: (why: string) => `The recording could not be read: ${why}`, loading: "Loading the recording",
    deleteTitle: "Delete audio", deleteUnwritten: "Delete the audio? Part of it has no text yet and never will. This can't be undone.", deleteBody: "Delete the audio? The text and summary stay. This can't be undone.",
    seconds: (n: number) => `${n} s`, minutes: (n: number) => `${n} min`, hours: (h: number, min: number) => [`${h} h`, min ? `${min} min` : ""].filter(Boolean).join(" "),
  },
  {
    hidden: "Rekaman disembunyikan dalam mode privasi.", noWords: "Tidak ada kata yang terdengar di rekaman ini.", voiceLink: "Settings › Voice",
    notPlayed: (why) => `Bagian ini tidak bisa diputar: ${why}`, notReloaded: (why) => `Ringkasan sudah ditulis, tetapi catatan tidak bisa dibaca lagi: ${why}`,
    time: (pos, total) => `${pos} dari ${total}`, player: "Pemutar", pause: "Jeda", play: "Putar", position: "Posisi", speed: "Kecepatan",
    running: "Rekaman ini masih berjalan. Teks dan ringkasan muncul setelah dihentikan.",
    heldSend: (provider) => `Proyek ini privat. Menulis teks mengirim audio ke ${provider} dan teksnya ke Claude.`, write: "Tulis teks",
    heldNoKey: "Proyek ini privat, jadi tidak ada yang dikirim. Untuk mendapat teks, tambahkan dulu kunci OpenAI atau OpenRouter di ", end: ".",
    writing: (written, parts) => `Menulis teks: ${fmtInt(written)} dari ${fmtInt(parts)} bagian`, summarising: "Menulis ringkasan…",
    noKeyBefore: "Audionya disimpan. Tambahkan kunci OpenAI atau OpenRouter di ", noKeyAfter: " dan teks dibuat sendiri.",
    cap: "Audionya disimpan. Batas bulanan untuk suara sudah tercapai, jadi teksnya menunggu.", anyway: "Tetap tulis",
    later: "Audionya disimpan. Teks belum bisa ditulis; dicoba lagi tiap 5 menit.", retry: "Coba lagi",
    failedKept: (n) => `${fmtInt(n)} bagian tidak bisa ditulis. Audionya disimpan.`, failedGone: (n) => `${fmtInt(n)} bagian tidak punya teks, dan audionya sudah dihapus.`,
    tooLong: "Teks terlalu panjang untuk diringkas. Teks asli ada di tabnya.", summaryFailed: "Ringkasan tidak bisa ditulis. Teks asli ada di tabnya.",
    costUnknown: "Biaya tidak diketahui", cost: (usd) => `Biaya teks dan ringkasan ${usd}`, audioDeleted: "Audio dihapus",
    notRead: (why) => `Rekaman tidak bisa dibaca: ${why}`, loading: "Memuat rekaman",
    deleteTitle: "Hapus audio", deleteUnwritten: "Hapus audio? Sebagian belum punya teks dan tidak akan pernah. Ini tidak bisa dibatalkan.", deleteBody: "Hapus audio? Teks dan ringkasan tetap ada. Ini tidak bisa dibatalkan.",
    seconds: (n) => `${fmtInt(n)} dtk`, minutes: (n) => `${fmtInt(n)} mnt`, hours: (h, min) => [`${fmtInt(h)} jam`, min ? `${fmtInt(min)} mnt` : ""].filter(Boolean).join(" "),
  },
);

const keyLink = () => <a href={SPEECH_SETTINGS_HREF} className="focus-ring rounded-sm underline underline-offset-2">{SAY().voiceLink}</a>;

export const recHidden = (): string => SAY().hidden;
export const noWords = (): string => SAY().noWords;

/** How many parts with audio the text writer is done with (written, silent or given up), of how many. */
export function writtenOf(d: RecDetail): { written: number; parts: number } {
  const parts = d.recording.segs.filter((s) => s.bytes > 0);
  return { written: parts.filter((s) => s.state !== "new").length, parts: parts.length };
}

/** What the note says about the state of its recording; empty when all is done. */
export function noticesOf(d: RecDetail): Notice[] {
  const { state, why, segs, summary, audio } = d.recording;
  const parts = segs.filter((s) => s.bytes > 0);
  const failed = parts.filter((s) => s.state === "failed").length;
  const t = SAY();
  switch (state) {
    case "recording": case "paused": return [{ text: t.running }];
    case "held": return d.price
      ? [{ text: t.heldSend(d.price.provider), action: { label: t.write, what: "text" } }]
      : [{ text: <>{t.heldNoKey}{keyLink()}{t.end}</>, action: { label: t.write, what: "text", disabled: true } }];
    case "writing": return [{ work: "hear", text: t.writing(writtenOf(d).written, parts.length) }];
    case "summarising": return [{ work: "write", text: t.summarising }];
    case "waiting":
      if (why === "no-key") return [{ text: <>{t.noKeyBefore}{keyLink()}{t.noKeyAfter}</> }];
      if (why === "cap") return [{ text: t.cap, action: { label: t.anyway, what: "text", overCap: true } }];
      return [{ text: t.later, action: { label: t.retry, what: "text" } }];
    case "ready": {
      const out: Notice[] = [];
      if (!parts.some((s) => s.state !== "silent")) return [{ text: t.noWords }];
      if (failed) out.push(audio === "kept"
        ? { text: t.failedKept(failed), action: { label: t.retry, what: "text" } }
        : { text: t.failedGone(failed) });
      if (why === "too-long") out.push({ text: t.tooLong });
      else if (summary.state === "failed") out.push({ text: t.summaryFailed, action: { label: t.retry, what: "summary" } });
      return out;
    }
  }
}

/** True when "Write the summary again" can work: everything is done and there is text. */
export const canRewrite = (d: RecDetail | null): boolean => d?.recording.state === "ready" && d.recording.segs.some((s) => !!s.text);

const DONE = new Set(["writing", "waiting", "summarising", "ready"]);
/** "12:04 · 5.2 MB · Text and summary cost $0.06" */
export function factsOf(d: RecDetail): string {
  const { recording: r } = d;
  const spent = r.segs.some((s) => s.state === "done") || r.summary.state === "done";
  const t = SAY();
  const cost = !DONE.has(r.state) || !spent ? null : d.usd === null ? t.costUnknown : t.cost(fmtUsd(d.usd));
  return [fmtRecTime(d.seconds * 1000), r.audio === "deleted" ? t.audioDeleted : d.bytes > 0 ? fmtBytes(d.bytes) : null, cost].filter(Boolean).join(" · ");
}

/** True while the note has audio that can be deleted. */
export const hasAudio = (d: RecDetail | null): boolean => !!d && d.recording.audio === "kept" && !isRunning(d) && d.bytes > 0;

/** How long a recording is, in words: "40 s", "12 min", "1 h 5 min". */
export function lengthText(seconds: number): string {
  if (seconds < 60) return SAY().seconds(Math.round(seconds));
  const min = Math.round(seconds / 60);
  return min < 60 ? SAY().minutes(min) : SAY().hours(Math.floor(min / 60), min % 60);
}

const NOTE_LINE = "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-foreground/[0.04] px-3 py-2 text-sm";
/** Above the player: the big recorder while this tab records the note, then how far the text and the summary are, and what went wrong. Nothing when all is done. */
export function RecordingHead({ rec, id, readOnly, hidden }: { rec: RecordingState; /** The note's id. */ id: string; readOnly: boolean; /** Privacy mode is on: voices and words stay off the screen. */ hidden?: boolean }) {
  const { detail: d, error } = rec;
  const here = useRecordsHere(id);
  if (hidden) return <p className={cn(NOTE_LINE, "text-muted-foreground")}>{SAY().hidden}</p>;
  if (here) return <RecorderBig note={id} />;
  if (!d) return error ? <p role="alert" className="text-sm text-tone-danger-fg">{SAY().notRead(error)}</p> : <Skeleton label={SAY().loading} className="h-12" />;
  const { note } = d.recording;
  return (
    <>
      <div role="status" className="flex flex-col gap-1 empty:hidden">
        {noticesOf(d).map((n, i) => (
          <div key={i} className={NOTE_LINE}>
            <p className="flex min-w-0 flex-1 items-center gap-2">{n.work && <ActMark act={n.work} />}<span className="min-w-0">{n.text}</span></p>
            {n.action && <Button size="sm" variant="outline" disabled={readOnly || rec.busy || n.action.disabled}
              onClick={() => { const { what, overCap } = n.action!; rec.act(() => retryRecording(note, { what, ...(overCap ? { overCap } : {}) })); }}>{n.action.label}</Button>}
          </div>
        ))}
      </div>
      {error && !isRunning(d) && <p role="alert" className="text-sm break-words text-tone-danger-fg">{error}</p>}
    </>
  );
}

/** Asks before the audio goes; the text and the summary stay. */
export function DeleteAudioDialog({ rec, open, onClose }: { rec: RecordingState; open: boolean; onClose: () => void }) {
  if (!rec.detail) return null;
  const { note, segs } = rec.detail.recording;
  const unwritten = segs.some((s) => s.state === "new" && s.bytes > 0);
  return (
    <ConfirmDialog open={open} title={SAY().deleteTitle} destructive confirmLabel={SAY().deleteTitle} busy={rec.busy}
      body={unwritten ? SAY().deleteUnwritten : SAY().deleteBody}
      onCancel={onClose} onConfirm={() => { onClose(); rec.act(() => deleteAudio(note)); }} />
  );
}
