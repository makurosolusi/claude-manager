import { useEffect, useMemo, useState } from "react";
import { Play } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PICTURE_H, pictureRoom, pictureRow, useNearScreen } from "@/components/chat.preview.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { authedFetch, serveUrl } from "@/lib/chat.paths.lookup.ts";
import { cn } from "@/lib/cn.ts";
import { stampOf } from "@/lib/stamp.ts";
import type { Proof, ProofFile } from "../../proofs/proofs.types.ts";

const SAY = words(
  { proof: "Proof of the work", before: "Before", after: "After", video: "Video", play: "Play", noBefore: "No earlier picture",loading: "Loading…", gone: "This file is no longer on this computer.", failed: (why: string) => `Could not load this: ${why}`, retry: "Try again" },
  { proof: "Bukti pekerjaan", before: "Sebelum", after: "Sesudah", video: "Video", play: "Putar", noBefore: "Tidak ada gambar sebelumnya",loading: "Memuat…", gone: "File ini sudah tidak ada di komputer ini.", failed: (why) => `Belum bisa dimuat: ${why}`, retry: "Coba lagi" },
);

const iso = (at: number) => new Date(at).toISOString();
/** A side's name for the viewer and screen readers: the word and the time, never a file name. */
const named = (label: string, at: number) => `${label} · ${stampOf(iso(at), Date.now())!.when}`;

/** The one line above a picture or video. */
function Label({ label, at }: { label: string; at: number }) {
  return <p className="truncate text-xs text-muted-foreground"><span className="font-medium text-foreground">{label}</span> · <Stamp at={iso(at)} /></p>;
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

/** Every picture box has one height, loading or loaded, so nothing below jumps. */
const BOX = cn(PICTURE_H, "w-full rounded-md border bg-muted/30");
const NOTE = "flex items-center justify-center gap-2 px-2 text-center text-xs text-muted-foreground";

function Missing({ loaded, name, retry }: { loaded: Exclude<Loaded, { state: "ready" }>; name: string; retry: () => void }) {
  if (loaded.state === "loading") return <p aria-busy="true" className={cn(BOX, NOTE)}>{SAY().loading}</p>;
  if (loaded.state === "gone") return <ImagePlaceholder label={name} why={SAY().gone} className={BOX} />;
  return (
    <div role="alert" className={cn(BOX, NOTE, "flex-col")}>
      <span>{SAY().failed(loaded.why)}</span>
      <button type="button" onClick={retry} className="h-7 rounded-md border bg-background px-3 text-foreground outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11">{SAY().retry}</button>
    </div>
  );
}

/** One side: its label and time on one line, then the whole picture. */
function Side({ label, at, loaded, retry, onOpen }: { label: string; at: number; loaded: Loaded; retry: () => void; onOpen: () => void }) {
  const [broken, setBroken] = useState(false);
  const name = named(label, at);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Label label={label} at={at} />
      {loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
        : broken ? <ImagePlaceholder label={name} why={loadFailed()} className={BOX} />
        : <PictureButton name={name} onOpen={onOpen} className={BOX}><img src={loaded.url} alt={name} onError={() => setBroken(true)} className="max-h-full max-w-full object-contain" /></PictureButton>}
    </div>
  );
}

function Pictures({ before, after, near }: { before?: ProofFile; after: ProofFile; near: boolean }) {
  const [was, retryWas] = useProofFile(near ? before?.file : undefined);
  const [now, retryNow] = useProofFile(near ? after.file : undefined);
  const [open, setOpen] = useState<string | null>(null);
  const wasBlob = was.state === "ready" ? was.blob : null;
  const nowBlob = now.state === "ready" ? now.blob : null;
  const pictures = useMemo(() => [
    ...(before && wasBlob ? [{ key: before.file, blob: wasBlob, label: named(SAY().before, before.at) }] : []),
    ...(nowBlob ? [{ key: after.file, blob: nowBlob, label: named(SAY().after, after.at) }] : []),
  ], [before?.file, after.file, wasBlob, nowBlob]);
  return (
    <>
      <div className={pictureRow(before ? 2 : 1)}>
        {before && <Side label={SAY().before} at={before.at} loaded={was} retry={retryWas} onOpen={() => setOpen(before.file)} />}
        <Side label={SAY().after} at={after.at} loaded={now} retry={retryNow} onOpen={() => setOpen(after.file)} />
      </div>
      {!before && <p className="text-xs text-muted-foreground">{SAY().noBefore}</p>}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/** A video is only downloaded once asked for; until then a plain box with a play button stands in. */
function Video({ after }: { after: ProofFile }) {
  const [asked, setAsked] = useState(false);
  const [loaded, retry] = useProofFile(asked ? after.file : undefined);
  const name = named(SAY().video, after.at);
  return (
    <div className="flex flex-col gap-1">
      <Label label={SAY().video} at={after.at} />
      {!asked ? (
        <button type="button" aria-label={`${SAY().play} ${name}`} onClick={() => setAsked(true)} className={cn(BOX, NOTE, "cursor-pointer outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")}>
          <Play aria-hidden className="size-4" />{SAY().play}
        </button>
      ) : loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
        // A gif is a moving picture, which a video element cannot play.
        : after.file.endsWith(".gif") ? <img src={loaded.url} alt={name} className={cn(BOX, "object-contain")} />
        : <video controls autoPlay autoFocus playsInline src={loaded.url} aria-label={name} className={cn(BOX, "bg-black")} />}
    </div>
  );
}

/** A shared proof as one card: before and after side by side, one above the other on a phone (a tap opens the viewer), a
 * single picture, or a video. Its pictures load when it scrolls near, a video when played. */
export function ProofCard({ proof }: { proof: Proof }) {
  const [ref, near] = useNearScreen<HTMLElement>();
  return (
    <figure ref={ref} aria-label={SAY().proof} className={cn("flex min-w-0 flex-col gap-2 rounded-xl border p-2", proof.before ? pictureRoom(2) : "w-full sm:max-w-sm")}>
      {proof.kind === "video" ? <Video after={proof.after} /> :<Pictures before={proof.before} after={proof.after} near={near} />}
      <figcaption className="text-sm break-words">{proof.caption}</figcaption>
    </figure>
  );
}
