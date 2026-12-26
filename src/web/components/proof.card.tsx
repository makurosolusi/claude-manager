import { useEffect, useMemo, useState } from "react";
import { words } from "../../lang/lang.ts";
import { ImagePlaceholder, loadFailed } from "@/components/chat.images.tsx";
import { BlobLightbox } from "@/components/chat.lightbox.tsx";
import { PictureButton } from "@/components/picture.button.tsx";
import { authedFetch, serveUrl } from "@/lib/chat.paths.lookup.ts";
import { cn } from "@/lib/cn.ts";
import { fmtTime } from "@/lib/format.ts";
import type { Proof, ProofFile } from "../../proofs/proofs.types.ts";

const SAY = words(
  { proof: "Proof of the work", before: "Before", after: "After", video: "Video", noBefore: "No earlier picture", loading: "Loading…", gone: "This file is no longer on this computer.", failed: (why: string) => `Could not load this: ${why}`, retry: "Try again" },
  { proof: "Bukti pekerjaan", before: "Sebelum", after: "Sesudah", video: "Video", noBefore: "Tidak ada gambar sebelumnya", loading: "Memuat…", gone: "File ini sudah tidak ada di komputer ini.", failed: (why) => `Belum bisa dimuat: ${why}`, retry: "Coba lagi" },
);

/** "11:22" today, with the day otherwise. */
export function proofTime(at: number, now: number = Date.now()): string {
  const full = fmtTime(new Date(at).toISOString(), now);
  return new Date(at).toDateString() === new Date(now).toDateString() ? full.slice(full.lastIndexOf(", ") + 2) : full;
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
const BOX = "h-40 w-full rounded-md border bg-muted/30 sm:h-48";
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
  const name = `${label} · ${proofTime(at)}`;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="truncate text-xs text-muted-foreground tabular-nums"><span className="font-medium text-foreground">{label}</span> · {proofTime(at)}</p>
      {loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
        : broken ? <ImagePlaceholder label={name} why={loadFailed()} className={BOX} />
        : <PictureButton name={name} onOpen={onOpen} className={BOX}><img src={loaded.url} alt={name} onError={() => setBroken(true)} className="max-h-full max-w-full object-contain" /></PictureButton>}
    </div>
  );
}

function Pictures({ before, after }: { before?: ProofFile; after: ProofFile }) {
  const [was, retryWas] = useProofFile(before?.file);
  const [now, retryNow] = useProofFile(after.file);
  const [open, setOpen] = useState<string | null>(null);
  const wasBlob = was.state === "ready" ? was.blob : null;
  const nowBlob = now.state === "ready" ? now.blob : null;
  const pictures = useMemo(() => [
    ...(before && wasBlob ? [{ key: before.file, blob: wasBlob, label: `${SAY().before} · ${proofTime(before.at)}` }] : []),
    ...(nowBlob ? [{ key: after.file, blob: nowBlob, label: `${SAY().after} · ${proofTime(after.at)}` }] : []),
  ], [before?.file, after.file, wasBlob, nowBlob]);
  return (
    <>
      <div className={before ? "grid grid-cols-2 gap-2" : "grid grid-cols-1"}>
        {before && <Side label={SAY().before} at={before.at} loaded={was} retry={retryWas} onOpen={() => setOpen(before.file)} />}
        <Side label={SAY().after} at={after.at} loaded={now} retry={retryNow} onOpen={() => setOpen(after.file)} />
      </div>
      {!before && <p className="text-xs text-muted-foreground">{SAY().noBefore}</p>}
      {open !== null && <BlobLightbox pictures={pictures} start={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Video({ after }: { after: ProofFile }) {
  const [loaded, retry] = useProofFile(after.file);
  const name = `${SAY().video} · ${proofTime(after.at)}`;
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-muted-foreground tabular-nums"><span className="font-medium text-foreground">{SAY().video}</span> · {proofTime(after.at)}</p>
      {loaded.state !== "ready" ? <Missing loaded={loaded} name={name} retry={retry} />
        // A gif is a moving picture, which a video element cannot play.
        : after.file.endsWith(".gif") ? <img src={loaded.url} alt={name} className={cn(BOX, "object-contain")} />
        : <video controls preload="metadata" src={loaded.url} aria-label={name} className={cn(BOX, "bg-black")} />}
    </div>
  );
}

/** A shared proof as one card: before and after side by side (a tap opens the viewer), a single picture, or a video. */
export function ProofCard({ proof }: { proof: Proof }) {
  return (
    <figure aria-label={SAY().proof} className={cn("flex w-full min-w-0 flex-col gap-2 rounded-xl border p-2", proof.before ? "sm:max-w-2xl" : "sm:max-w-sm")}>
      {proof.kind === "video" ? <Video after={proof.after} /> : <Pictures before={proof.before} after={proof.after} />}
      <figcaption className="text-sm break-words">{proof.caption}</figcaption>
    </figure>
  );
}
