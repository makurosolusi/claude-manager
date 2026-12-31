import type { RefObject } from "react";
import type { LucideIcon } from "lucide-react";
import { useNear, usePicture, type GetFile } from "@/components/people.file.tsx";

/** A message's still, fetched when its row comes near. `shown`: there is one, and nothing says it can't be shown. */
export function useStill(still: string | undefined, get: GetFile) {
  const { ref, near } = useNear<HTMLSpanElement>();
  const { src, error } = usePicture(still && near ? still : null, get);
  return { ref, src, shown: still !== undefined && error === null };
}

interface StillProps { boxRef: RefObject<HTMLSpanElement | null>; src: string | null }

/** A sticker as it is. The box has its size before the picture is there, so nothing jumps. */
export function StickerStill({ boxRef, src, alt }: StillProps & { alt: string }) {
  return <span ref={boxRef} data-media="sticker" className="block size-36 max-w-full">{src && <img src={src} alt={alt} draggable={false} className="size-full object-contain" />}</span>;
}

/** The icon's square of a video or a GIF, with its still behind the icon. */
export function StillSquare({ boxRef, src, icon: Icon }: StillProps & { icon: LucideIcon }) {
  return (
    <span ref={boxRef} aria-hidden className="relative flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-md bg-background text-muted-foreground">
      {src && <img src={src} alt="" draggable={false} className="absolute inset-0 size-full object-cover" />}
      {src ? <span className="relative flex size-6 items-center justify-center rounded-full bg-black/60 text-white"><Icon className="size-3.5" /></span> : <Icon className="size-5" />}
    </span>
  );
}
