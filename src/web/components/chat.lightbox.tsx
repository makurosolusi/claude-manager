// What every screen imports of the picture viewer. The viewer itself (chat.lightbox.view.tsx) is not in the first load: it is
// downloaded right after first paint (lib/lazy.page.tsx).
import type { ReactNode } from "react";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { words } from "../../lang/lang.ts";

/** One image the lightbox can show. */
export interface LightboxImage { key: string; mime: string; label: string; size?: number; /** Names this image in its list (two entries can share a file); the viewer follows it when the list changes. Default: `key`. */ id?: string; /** Names the bytes shown, where the same `id` or `key` can show others: a drawing stays with these. */ content?: string; /** A remote http(s) address to show instead of the stored attachment `key` names. */ src?: string; /** Its address lives only as long as the viewer, so there is no "Open original". */ noOriginal?: boolean; /** The name Download saves under, when `label` is words about the picture. */ file?: string }

const SAY = words({ enlarge: (name: string) => `Enlarge ${name}` }, { enlarge: (name) => `Perbesar ${name}` });

/** The name of a button that opens a picture in the viewer. */
export const enlargeLabel = (name: string): string => SAY().enlarge(name);
/** The viewer's toolbar button look (an icon button on the dark bar), for the buttons a caller adds with `actions`. */
export const LIGHTBOX_BTN = "inline-flex size-9 items-center justify-center rounded-md text-white/90 outline-hidden hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-white disabled:opacity-40 max-sm:size-11";

export interface LightboxProps {
  images: readonly LightboxImage[]; start: number; onClose: () => void;
  /** Extra buttons for the current image, before the zoom controls. */
  actions?: (image: LightboxImage, index: number) => ReactNode;
  /** Inside a layer that is already modal (the expanded dock panel): fills it and takes its keys, instead of opening a second dialog. */
  embedded?: boolean;
  /** False where the caller has its own way to draw on the picture. */
  edit?: boolean;
  /** False for private pictures: they are never offered to a manager's message box. */
  share?: boolean;
}

/** A picture already in memory. */
export interface BlobPicture { key: string; blob: Blob; label: string; size?: number; file?: string }

export interface BlobLightboxProps { pictures: readonly BlobPicture[]; start: string; onClose: () => void; embedded?: boolean }

export const Lightbox = lazyPage("Lightbox", () => import("@/components/chat.lightbox.view.tsx").then((m) => m.Lightbox), { quiet: true });
export const BlobLightbox = lazyPage("BlobLightbox", () => import("@/components/chat.lightbox.view.tsx").then((m) => m.BlobLightbox), { quiet: true });
