import { useEffect, useMemo, useState } from "react";
import { words } from "../../lang/lang.ts";
import { AudioPlayer } from "@/components/audio.player.tsx";
import { ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PICTURE_H, pictureRoom, pictureRow, useNearScreen } from "@/components/chat.preview.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { TopicLine } from "@/components/topic.line.tsx";
import { GoneLine, PlayOver, videoGone, VideoPlayer } from "@/components/video.player.tsx";
import { authedFetch, serveUrl } from "@/lib/chat.paths.lookup.ts";
import { cn } from "@/lib/cn.ts";
import { fmtClock } from "@/lib/mic.record.ts";
import { stampOf } from "@/lib/stamp.ts";
import type { Topic } from "../../board/board.types.ts";
import type { Proof, ProofFile } from "../../proofs/proofs.types.ts";

const SAY = words(
  { proof: "Proof of the work", before: "Before", after: "After", yours: "Your picture", part: "After · part of the screen", video: "Video", audio: "Audio", noBefore: "No earlier picture", loading: "Loading…", gone: "This file is no longer on this computer.", allGone: "The pictures are no longer on this computer.", pictureGone: "The picture is no longer on this computer.", failed: (why: string) => `Could not load this: ${why}`, retry: "Try again" },
  { proof: "Bukti pekerjaan", before: "Sebelum", after: "Sesudah", yours: "Gambar Anda", part: "Sesudah · bagian layar", video: "Video", audio: "Audio", noBefore: "Tidak ada gambar sebelumnya", loading: "Memuat…", gone: "File ini sudah tidak ada di komputer ini.", allGone: "Gambarnya sudah tidak ada di komputer ini.", pictureGone: "Gambarnya sudah tidak ada di komputer ini.", failed: (why) => `Belum bisa dimuat: ${why}`, retry: "Coba lagi" },
);

const iso = (at: number) => new Date(at).toISOString();
/** A side's name for the viewer and screen readers: the word and the time, never a file name. */
const named = (label: string, at: number) => `${label} · ${stampOf(iso(at), Date.now())!.when}`;

/** Above a picture, video or sound: what it is, then when it was taken, on its own line so a narrow side never cuts it. */
function Label({ label, at }: { label: string; at: number }) {
  return (
    <p className="flex min-w-0 flex-col text-xs">
      <span title={label} className="truncate font-medium text-foreground">{label}</span>
      <Stamp at={iso(at)} />
    </p>
  );
}

type Loaded = { state: "loading" } | { state: "ready"; url: string; blob: Blob } | { state: "gone" } | { state: "failed"; why: string };

/** The file as a blob address (the serve route needs the page token), revoked on unmount; `retry` asks again. */
function useProofFile(file: string | undefined): [Loaded, () => void] {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!file) return;
    let live = true;
    let url: string | null = null;
    setLoaded({ state: "loading" });
    (async () => {
      const res = await authedFetch(serveUrl(file));
      if (res.status === 404) return live && setLoaded({ state: "gone" });
      if (!res.ok) throw new Error(`error ${res.status}`);
      const blob = await res.blob();
      if (live) setLoaded({ state: "ready", url: (url = URL.createObjectURL(blob)), blob });
    })().catch((err: unknown) => { if (live) setLoaded({ state: "failed", why: (err as Error).message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [file, round]);
  return [loaded, () => setRound((n) => n + 1)];
}

/** A picture this much taller than wide (a phone's screen) gets the phone's frame. */
const TALL_RATIO = 1.2;
/** The widest frame: a flatter strip would be too low to see. */
const WIDEST = 3;

/** One shape, loading or loaded, so nothing below jumps. `tall` is unset on a proof that does not say its size. */
interface Frame { className: string; style?: React.CSSProperties; tall?: boolean }

/** The frame follows the stored size; `--picture-h`, where a compact place sets it, caps the height. */
function frameOf({ width, height }: Pick<Proof, "width" | "height">): Frame {
  if (!width || !height) return { className: cn(PICTURE_H, "w-full rounded-md bg-foreground/[0.04]") };
  const tall = height > width * TALL_RATIO;
  return { tall, className: "max-h-[var(--picture-h,40rem)] w-full rounded-md bg-foreground/[0.04]", style: { aspectRatio: tall ? "9 / 16" : String(Math.min(width / height, WIDEST)) } };
}

const NOTE = "flex items-center justify-center gap-2 px-2 text-center text-xs text-muted-foreground";

function Missing({ loaded, name, retry }: { loaded: Exclude<Loaded, { state: "ready" }>; name: string; retry: () => void }) {
  if (loaded.state === "loading") return <p aria-busy="true" className={cn("size-full", NOTE)}>{SAY().loading}</p>;
  if (loaded.state === "gone") return <ImagePlaceholder label={name} why={SAY().gone} className="size-full" />;
  return (
    <div role="alert" className={cn("size-full", NOTE, "flex-col")}>
      <span>{SAY().failed(loaded.why)}</span>
      <button type="button" onClick={retry} className="h-7 rounded-md border bg-background px-3 text-foreground outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">{SAY().retry}</button>
    </div>
  );
}

/** One side: its label and time, then the whole picture. */
function Side({ label, at, frame, loaded, retry, onOpen }: { label: string; at: number; frame: Frame; loaded: Loaded; retry: () => void; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  const name = named(label, at);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label label={label} at={at} />
      <div className={frame.className} style={frame.style}>
        {loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
          : broken ? <ImagePlaceholder label={name} why={loadFailed()} className="size-full" />
          : <PictureButton name={name} onOpen={onOpen} pinned className="size-full"><img src={loaded.url} alt={name} onError={() => setBroken(true)} className="absolute inset-0 size-full object-contain" /></PictureButton>}
      </div>
    </div>
  );
}

function Pictures({ before, after, beforeFrom, part, near, frame }: Pick<Proof, "before" | "after" | "beforeFrom" | "part"> & { near: boolean; frame: Frame }) {
  const wasLabel = beforeFrom === "owner" ? SAY().yours : SAY().before;
  const nowLabel = part ? SAY().part : SAY().after;
  const [was, retryWas] = useProofFile(near ? before?.file : undefined);
  const [now, retryNow] = useProofFile(near ? after.file : undefined);
  const [open, setOpen] = useState<string | null>(null);
  const wasBlob = was.state === "ready" ? was.blob : null;
  const nowBlob = now.state === "ready" ? now.blob : null;
  const pictures = useMemo(() => [
    ...(before && wasBlob ? [{ key: before.file, blob: wasBlob, label: named(wasLabel, before.at) }] : []),
    ...(nowBlob ? [{ key: after.file, blob: nowBlob, label: named(nowLabel, after.at) }] : []),
  ], [before?.file, after.file, wasBlob, nowBlob, wasLabel, nowLabel]);
  if (now.state === "gone" && (!before || was.state === "gone")) return <GoneLine>{before ? SAY().allGone : SAY().pictureGone}</GoneLine>;
  return (
    <>
      {/* Two phone screens fit side by side on a phone; wider pictures need the width there. */}
      <div className={!before ? "contents" : frame.tall === undefined ? pictureRow(2) : cn("grid gap-2", frame.tall ? "grid-cols-2" : "grid-cols-1 sm:grid-cols-2")}>
        {before && <Side label={wasLabel} at={before.at} frame={frame} loaded={was} retry={retryWas} onOpen={() => setOpen(before.file)} />}
        <Side label={nowLabel} at={after.at} frame={frame} loaded={now} retry={retryNow} onOpen={() => setOpen(after.file)} />
      </div>
      {!before && <p className="text-xs text-muted-foreground">{SAY().noBefore}</p>}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** A video with its still; it is asked for when played. */
function Video({ after, poster, ms, near, frame }: { after: ProofFile; poster?: string; ms?: number; near: boolean; frame: Frame }) {
  const [still] = useProofFile(near ? poster : undefined);
  const name = named(SAY().video, after.at);
  const stillUrl = still.state === "ready" ? still.url : undefined;
  const [vanished, setVanished] = useState(false);
  // A still that is gone usually means the video is too: one byte of it answers that without a download.
  useEffect(() => {
    if (still.state !== "gone") return;
    let live = true;
    authedFetch(serveUrl(after.file), { headers: { Range: "bytes=0-0" } }).then(
      (res) => { if (live && res.status === 404) setVanished(true); },
      (err: unknown) => console.warn(`proof: could not check ${after.file}: ${(err as Error).message}`),
    );
    return () => { live = false; };
  }, [still.state, after.file]);
  if (vanished) return <GoneLine>{videoGone()}</GoneLine>;
  const label = <Label label={SAY().video} at={after.at} />;
  if (after.file.endsWith(".gif")) return <Moving file={after.file} name={name} still={stillUrl} ms={ms} frame={frame} label={label} />;
  return <VideoPlayer file={after.file} name={name} still={stillUrl} ms={ms} className={frame.className} style={frame.style}>{label}</VideoPlayer>;
}

/** A gif is a moving picture, which a video element cannot play: loaded whole, once asked for. */
function Moving({ file, name, still, ms, frame, label }: { file: string; name: string; still?: string; ms?: number; frame: Frame; label: React.ReactNode }) {
  const [asked, setAsked] = useState(false);
  const [loaded, retry] = useProofFile(asked ? file : undefined);
  if (loaded.state === "gone") return <GoneLine>{videoGone()}</GoneLine>;
  return (
    <div className="flex flex-col gap-1">
      {label}
      <div className={cn("relative", frame.className)} style={frame.style}>
        {!asked ? <PlayOver name={name} still={still} time={ms === undefined ? undefined : fmtClock(ms)} onPlay={() => setAsked(true)} />
          : loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
          : <img src={loaded.url} alt={name} className="size-full object-contain" />}
      </div>
    </div>
  );
}

function Sound({ after, tracks, caption }: Pick<Proof, "after" | "tracks" | "caption">) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label label={SAY().audio} at={after.at} />
      <AudioPlayer tracks={tracks?.length ? tracks : [after]} name={named(SAY().audio, after.at)} saveAs={caption} />
    </div>
  );
}

/** A shared proof as one card: before and after side by side, one above the other on a phone (a tap opens the viewer), a
 * single picture, a video or sound. Its pictures load when it scrolls near, a video and sound when played. `topic`: the request it
 * is about, where the place it stands in does not say it. */
export function ProofCard({ proof, topic, hidePaths }: { proof: Proof; topic?: Topic; hidePaths?: boolean }) {
  const [ref, near] = useNearScreen<HTMLElement>();
  const frame = frameOf(proof);
  // Phone screens need no more width than it takes to read them.
  const room = proof.kind === "audio" ? "w-full sm:max-w-md" : frame.tall ? cn("w-full", proof.before ? "max-w-lg" : "max-w-60") : proof.before ? pictureRoom(2) : "w-full sm:max-w-sm";
  return (
    <figure ref={ref} aria-label={SAY().proof} className={cn("flex min-w-0 flex-col gap-2 rounded-xl bg-foreground/[0.04] p-2", room)}>
      {topic && <TopicLine about={{ kind: "request", topic }} hidePaths={hidePaths} />}
      {proof.kind === "audio" ? <Sound key={proof.after.file} after={proof.after} tracks={proof.tracks} caption={proof.caption} />
        : proof.kind === "video" ? <Video key={proof.after.file} after={proof.after} poster={proof.poster} ms={proof.ms} near={near} frame={frame} />
        : <Pictures before={proof.before} after={proof.after} beforeFrom={proof.beforeFrom} part={proof.part} near={near} frame={frame} />}
      <figcaption className="text-sm break-words">{proof.caption}</figcaption>
    </figure>
  );
}
