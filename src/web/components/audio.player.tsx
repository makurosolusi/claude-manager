import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Download, Pause, Play, Repeat, Repeat1, RotateCcw, RotateCw, Volume2, VolumeX } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Select } from "@/components/ui/select.tsx";
import { GoneLine, MediaNote } from "@/components/video.player.tsx";
import { setAudioPrefs, SPEEDS, useAudioPrefs } from "@/lib/audio.prefs.ts";
import { cn } from "@/lib/cn.ts";
import { askMedia, GoneError, useMedia } from "@/lib/media.link.ts";
import { fmtClock } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";
import type { ProofTrack } from "../../proofs/proofs.types.ts";

// Sound in the chat: one to five tracks with one set of controls. Loading, links and "one at a time" are in lib/media.link.ts.

const SAY = words(
  {
    nth: (n: number) => `Audio ${n}`, play: "Play", pause: "Pause", back: "Back 10 seconds", forward: "Forward 10 seconds", position: "Position", time: (pos: string, total: string) => `${pos} of ${total}`,
    speed: "Speed", volume: "Volume", mute: "Mute", unmute: "Unmute", repeat: { off: "Repeat: off", one: "Repeat: this one", all: "Repeat: all" }, download: "Download",
    slow: "Slow connection, still loading…", failed: "Could not load the sound.", notSaved: "Could not download the sound.", gone: "The sound is no longer on this computer.",
  },
  {
    nth: (n) => `Audio ${n}`, play: "Putar", pause: "Jeda", back: "Mundur 10 detik", forward: "Maju 10 detik", position: "Posisi", time: (pos, total) => `${pos} dari ${total}`,
    speed: "Kecepatan", volume: "Volume", mute: "Bisukan", unmute: "Bunyikan", repeat: { off: "Ulangi: mati", one: "Ulangi: yang ini", all: "Ulangi: semua" }, download: "Download",
    slow: "Koneksi lambat, masih memuat…", failed: "Suaranya belum bisa dimuat.", notSaved: "Suaranya belum bisa di-download.", gone: "Suaranya sudah tidak ada di komputer ini.",
  },
);

/** One press of back or forward, and one of an arrow key. */
const JUMP_S = 10;
const ARROW_S = 5;
/** A wave's letters go from `k` (silent) to `t` (loud). */
const SILENT = "k".charCodeAt(0);
const LOUDEST = "t".charCodeAt(0) - SILENT;
const FILE_NAME_MAX = 80;

type Repeats = "off" | "one" | "all";

/** `title` as a file name every system takes, with the extension the sound really has. */
export function saveName(title: string, file: string): string {
  const plain = [...title.replace(/[\p{Cc}\\/:*?"<>|]+/gu, " ").replace(/\s+/g, " ").trim()].slice(0, FILE_NAME_MAX).join("").replace(/[. ]+$/, "");
  return `${plain || "audio"}${/\.[A-Za-z0-9]{1,7}$/.exec(file)?.[0].toLowerCase() ?? ""}`;
}

/** True when the focused control needs `key` for itself. */
function takesKey(el: HTMLElement, key: string): boolean {
  if (el.tagName === "SELECT") return true;
  return key === " " ? el.tagName === "BUTTON" : el.tagName === "INPUT" && el.dataset.keys === "own";
}

/** The loudness over the length, or a plain bar where it is unknown; `part` (0 to 1) of it has been played. */
function Wave({ wave, part }: { wave?: string; part: number }) {
  const place = { left: `${part * 100}%` };
  return (
    <div aria-hidden className="relative flex h-full items-center gap-0.5">
      {wave
        ? [...wave].map((letter, n) => <span key={n} style={{ height: `${Math.min(Math.max(0, letter.charCodeAt(0) - SILENT), LOUDEST) * 10 + 10}%` }} className={cn("min-w-0 flex-1 rounded-full", (n + 0.5) / wave.length <= part ? "bg-primary" : "bg-foreground/25")} />)
        : <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-foreground/25"><span style={{ width: `${part * 100}%` }} className="absolute inset-y-0 left-0 bg-primary" /></span>}
      <span style={place} className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-primary" />
    </div>
  );
}

/** A round arrow with the seconds it jumps in it. */
function Jump({ by }: { by: 1 | -1 }) {
  const Arrow = by < 0 ? RotateCcw : RotateCw;
  return <span aria-hidden className="relative inline-flex"><Arrow className="size-6" strokeWidth={1.5} /><span className="absolute inset-0 flex items-center justify-center text-[0.5rem] font-semibold">{JUMP_S}</span></span>;
}

/** Plays `tracks` in order. `name` tells the player from others to a screen reader, `saveAs` names the file of a track without a title. */
export function AudioPlayer({ tracks, name, saveAs }: { tracks: readonly Omit<ProofTrack, "at">[]; name: string; saveAs: string }) {
  const t = SAY();
  const many = tracks.length > 1;
  const [now, setNow] = useState(0);
  const [repeat, setRepeat] = useState<Repeats>("off");
  const [gone, setGone] = useState<ReadonlySet<number>>(new Set());
  const [saving, setSaving] = useState<"busy" | "failed" | null>(null);
  const prefs = useAudioPrefs();
  const track = tracks[now]!;
  const [player, s] = useMedia(track.file);
  /** The track started by itself, so a missing one is passed over. */
  const byItself = useRef(false);
  useEffect(() => player.tune(prefs), [player, prefs]);

  const lengthOf = (n: number): number | undefined => player.lengths.get(tracks[n]!.file) ?? (tracks[n]!.ms === undefined ? undefined : tracks[n]!.ms! / 1000);
  const titleOf = (n: number): string => tracks[n]!.title ?? t.nth(n + 1);
  const length = lengthOf(now);
  const at = Math.min(s.at, length ?? s.at);
  const seek = (to: number) => { if (length !== undefined) player.seek(Math.min(to, length)); };
  const start = (n: number) => { setNow(n); player.play(tracks[n]!.file, 0); };
  /** Starts the next track that is still there; `round`: after the last comes the first. */
  const follow = (missing: ReadonlySet<number>, round: boolean) => {
    for (let n = now + 1; n <= now + tracks.length; n++) {
      if (n >= tracks.length && !round) return;
      if (!missing.has(n % tracks.length)) return start(n % tracks.length);
    }
  };
  const missing = (n: number) => { const all = new Set(gone).add(n); setGone(all); return all; };
  player.onEnd = () => { byItself.current = true; if (repeat === "one") start(now); else follow(gone, repeat === "all"); };
  player.onGone = () => { const all = missing(now); if (byItself.current) follow(all, repeat === "all"); };
  const pick = (n: number) => { byItself.current = false; start(n); };
  const toggle = () => {
    byItself.current = false;
    if (s.on) player.pause();
    else if (gone.has(now)) follow(gone, true);
    else player.play();
  };
  const save = async () => {
    setSaving("busy");
    try {
      const a = document.createElement("a");
      a.href = await askMedia(track.file);
      a.download = saveName(track.title ?? (many ? `${saveAs} ${now + 1}` : saveAs), track.file);
      a.click();
      setSaving(null);
    } catch (err) {
      if (err instanceof GoneError) missing(now);
      else console.warn(`audio: could not save ${track.file}: ${(err as Error).message}`);
      setSaving(err instanceof GoneError ? null : "failed");
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const el = e.target as HTMLElement;
    const by = e.key === "ArrowRight" || (e.key === "ArrowUp" && el.tagName === "INPUT") ? ARROW_S : e.key === "ArrowLeft" || (e.key === "ArrowDown" && el.tagName === "INPUT") ? -ARROW_S : 0;
    if ((!by && e.key !== " ") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || takesKey(el, e.key)) return;
    e.preventDefault();
    if (by) seek(at + by);
    else if (!e.repeat) toggle();
  };

  const silent = prefs.muted || prefs.volume === 0;
  const pos = fmtClock(at * 1000);
  const total = length === undefined ? null : fmtClock(length * 1000);
  const percent = Math.round((prefs.muted ? 0 : prefs.volume) * 100);
  const note = s.slow ? { text: t.slow, retry: () => player.retry() } : s.bad === "failed" ? { text: t.failed, retry: () => player.retry() } : saving === "failed" ? { text: t.notSaved, retry: save } : null;
  const repeats: readonly Repeats[] = many ? ["off", "one", "all"] : ["off", "one"];
  const mark = s.on ? <Pause aria-hidden className="size-4 fill-current" /> : <Play aria-hidden className="size-4 fill-current" />;
  if (gone.size === tracks.length) return <GoneLine>{t.gone}</GoneLine>;
  return (
    // Focusable by a press only, so the keys also work after a press beside the buttons.
    <div role="group" aria-label={name} tabIndex={-1} onKeyDown={onKeyDown} className="flex min-w-0 flex-col gap-1 outline-hidden">
      <audio ref={player.attach} preload="metadata" />
      {!many && track.title && <p title={track.title} className="truncate text-sm font-medium">{track.title}</p>}
      {many && (
        // The gap keeps the wave from reading as part of the last row.
        <ol className="mb-3 flex flex-col gap-0.5">
          {tracks.map((_, n) => {
            const current = n === now;
            const long = lengthOf(n);
            const time = long === undefined ? "" : fmtClock(long * 1000);
            return (
              <li key={n}>
                <button type="button" disabled={gone.has(n)} aria-current={current || undefined} onClick={() => (current ? toggle() : pick(n))}
                  aria-label={gone.has(n) ? undefined : [`${current && s.on ? t.pause : t.play} ${titleOf(n)}`, time].filter(Boolean).join(", ")}
                  className={cn("flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-sm focus-ring-inset enabled:hover:bg-accent max-sm:min-h-touch", current && "bg-foreground/[0.06] font-medium", gone.has(n) && "text-muted-foreground")}>
                  <span aria-hidden className="flex w-4 flex-none justify-center text-xs text-muted-foreground tabular-nums">{current && !gone.has(n) ? <span className="text-foreground">{mark}</span> : n + 1}</span>
                  <span className="min-w-0 flex-1"><span title={titleOf(n)} className="block truncate">{titleOf(n)}</span>{gone.has(n) && <span className="block text-xs font-normal">{t.gone}</span>}</span>
                  {time && <span className="flex-none text-xs font-normal text-muted-foreground tabular-nums">{time}</span>}
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <div className="relative h-12 rounded-md has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
        <Wave wave={track.wave} part={length ? at / length : 0} />
        {/* Half a thumb (8 px) wider on both sides, so a press lands on the bar under the pointer. */}
        <input type="range" min={0} max={length ?? 0} step="any" value={at} disabled={length === undefined} aria-label={t.position} aria-valuetext={total ? t.time(pos, total) : pos} onChange={(e) => seek(Number(e.target.value))}
          className="absolute inset-y-0 -left-2 m-0 h-full w-[calc(100%+1rem)] cursor-pointer opacity-0 disabled:cursor-default" />
      </div>
      {/* One fixed line for the time and for what goes wrong, so nothing moves; on a phone the words take the place of the time. */}
      <div className="flex min-h-6 items-center justify-between gap-2 text-xs text-muted-foreground max-sm:min-h-touch">
        <span aria-hidden className={cn("flex-none tabular-nums", note && "max-sm:hidden")}>{pos}</span>
        <span role="status" className="flex min-w-0 items-center justify-center gap-1">{note && <MediaNote {...note} />}</span>
        <span aria-hidden className={cn("flex-none tabular-nums", note && "max-sm:hidden")}>{total}</span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex items-center gap-1 max-sm:w-full max-sm:justify-center max-sm:gap-3">
          <IconButton label={t.back} disabled={length === undefined} onClick={() => seek(at - JUMP_S)}><Jump by={-1} /></IconButton>
          <Button className="size-10 flex-none rounded-full p-0 has-[>svg]:px-0 max-sm:size-touch" aria-label={s.on ? t.pause : t.play} title={s.on ? t.pause : t.play} aria-busy={s.waiting || undefined} onClick={toggle}>
            {s.waiting ? <ActMark act="speak" className="text-current" /> : mark}
          </Button>
          <IconButton label={t.forward} disabled={length === undefined} onClick={() => seek(at + JUMP_S)}><Jump by={1} /></IconButton>
        </div>
        <div className="flex items-center gap-1 max-sm:w-full max-sm:justify-between">
          <Select label={t.speed} className="w-20 flex-none max-sm:w-24" value={prefs.speed} onChange={(e) => setAudioPrefs({ speed: Number(e.target.value) })}>
            {SPEEDS.map((v) => <option key={v} value={v}>{v}×</option>)}
          </Select>
          <IconButton label={silent ? t.unmute : t.mute} onClick={() => setAudioPrefs(silent ? { muted: false, volume: prefs.volume || 1 } : { muted: true })}>{silent ? <VolumeX aria-hidden className="size-4" /> : <Volume2 aria-hidden className="size-4" />}</IconButton>
          <input type="range" data-keys="own" min={0} max={100} step={5} value={percent} aria-label={t.volume} aria-valuetext={`${percent} %`} onChange={(e) => setAudioPrefs({ volume: Number(e.target.value) / 100, muted: false })} className="focus-ring h-hit w-20 cursor-pointer rounded-md accent-primary max-sm:hidden" />
          <IconButton label={t.repeat[repeat]} pressed={repeat !== "off"} onClick={() => setRepeat(repeats[(repeats.indexOf(repeat) + 1) % repeats.length]!)}>{repeat === "one" ? <Repeat1 aria-hidden className="size-4" /> : <Repeat aria-hidden className="size-4" />}</IconButton>
          <IconButton label={t.download} disabled={saving === "busy" || gone.has(now)} onClick={() => void save()}><Download aria-hidden className="size-4" /></IconButton>
        </div>
      </div>
    </div>
  );
}
