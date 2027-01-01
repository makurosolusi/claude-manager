import type { CSSProperties, ReactNode } from "react";
import { Play } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { useMedia } from "@/lib/media.link.ts";
import { fmtClock } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { play: "Play", slow: "Slow connection, still loading…", failed: "Could not load the video.", retry: "Try again", gone: "The video is no longer on this computer.", time: (pos: string, total: string) => `${pos} of ${total}` },
  { play: "Putar", slow: "Koneksi lambat, masih memuat…", failed: "Videonya belum bisa dimuat.", retry: "Coba lagi", gone: "Videonya sudah tidak ada di komputer ini.", time: (pos, total) => `${pos} dari ${total}` },
);

/** Said in place of the boxes once the files are gone. */
export const GoneLine = ({ children }: { children: string }) => <p role="status" className="text-xs text-muted-foreground">{children}</p>;
export const videoGone = (): string => SAY().gone;

/** What went wrong or takes long, in one plain line, with its way on. */
export const MediaNote = ({ text, retry }: { text: string; retry: () => void }) => (
  <>
    <span className="min-w-0">{text}</span>
    <button type="button" onClick={retry} className="focus-ring h-6 flex-none rounded-md px-1.5 font-medium text-foreground underline underline-offset-2 hover:bg-accent max-sm:h-touch">{SAY().retry}</button>
  </>
);

/** The still (or a quiet surface without one) as one big play button; `busy` once pressed, until the player takes over. */
export function PlayOver({ name, still, time, busy, onPlay }: { name: string; still?: string; time?: string; busy?: boolean; onPlay: () => void }) {
  return (
    <button type="button" aria-label={`${SAY().play} ${name}`} aria-busy={busy || undefined} onClick={onPlay} className="group absolute inset-0 flex size-full cursor-pointer items-center justify-center overflow-hidden rounded-md outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
      {still && <img src={still} alt="" className="absolute inset-0 size-full object-contain" />}
      <span aria-hidden className="relative inline-flex size-12 items-center justify-center rounded-full border bg-background text-foreground shadow-lg group-hover:bg-accent">{busy ? <ActMark act="speak" size={20} className="text-current" /> : <Play className="ml-0.5 size-5 fill-current" />}</span>
      {time && <span className="absolute right-2 bottom-2 rounded-md bg-background px-1.5 text-xs text-foreground tabular-nums">{time}</span>}
    </button>
  );
}

/** A video that plays while it loads, with the browser's own controls. Nothing is loaded before play; the still stays until the
 * first picture is there, and comes back when another player takes over. `children` stand above it, and go with it once the file is gone. */
export function VideoPlayer({ file, name, still, ms, className, style, children }: { file: string; name: string; still?: string; /** Its length, when known before it loads. */ ms?: number; className: string; style?: CSSProperties; children?: ReactNode }) {
  const [player, s] = useMedia(file);
  if (s.bad === "gone") return <GoneLine>{SAY().gone}</GoneLine>;
  const length = s.length !== null ? s.length * 1000 : ms;
  const total = length === undefined ? undefined : fmtClock(length);
  const time = s.at > 0 && total ? SAY().time(fmtClock(s.at * 1000), total) : total;
  const note = s.slow ? SAY().slow : s.bad && SAY().failed;
  // The button goes once the player has its link, so the keyboard moves to the player at once.
  const go = (start: () => void) => () => { player.focus(); start(); };
  return (
    <div className="flex flex-col gap-1">
      {children}
      <div className={className} style={style}>
        <div className="relative size-full">
          <video ref={player.attach} controls={s.linked} tabIndex={s.linked ? undefined : -1} playsInline preload="metadata" poster={still} aria-label={name} className="size-full object-contain outline-hidden" />
          {!s.linked && <PlayOver name={name} still={still} time={time} busy={s.on} onPlay={go(() => player.play())} />}
        </div>
      </div>
      <div role="status" className="flex flex-wrap items-center gap-x-1 text-xs text-muted-foreground empty:hidden">{note && <MediaNote text={note} retry={go(() => player.retry())} />}</div>
    </div>
  );
}
