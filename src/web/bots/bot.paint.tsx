import type { ReactNode, SVGProps } from "react";
import { isBotColor } from "./bots.catalog.ts";

export type FaceProps = Omit<SVGProps<SVGSVGElement>, "color" | "id"> & {
  /** A palette name (BOT_COLORS, drawn with `--bot-<name>`) or any CSS colour; omitted = the face's own colour. */
  color?: string;
  /** Pixel size (square); readable from 20 to 160. */
  size?: number;
  /** Accessible name; defaults to "<Label> bot". */
  title?: string;
  /** The name is written next to it: hide from assistive tech. */
  decorative?: boolean;
};

export const paletteFill = (color: string): string => (isBotColor(color) ? `var(--bot-${color})` : color);
export const faceName = (decorative: boolean, name: string) => (decorative ? { "aria-hidden": true } : { role: "img", "aria-label": name });

/** Paint tokens with fallbacks, so a face renders even where bots.css or the app tokens are missing. Screen, eye, sticker fill and ink are the same in both themes. */
export const INK = "var(--bot-ink, #0f172a)";
export const ACC = "var(--bot-acc, #f8fafc)";
export const EYE_FILL = "var(--bot-eye, #e6f4ff)";
export const SCREEN = "var(--bot-screen, #0b1220)";

/** Sticker look: light fill, dark outline, so accessories read on any head colour, disc or page background in both themes. */
export const STICKER = { fill: ACC, stroke: INK, strokeWidth: 2.5, strokeLinejoin: "round" } as const;
export const EYE = { fill: EYE_FILL } as const;
export const EYE_LINE = { fill: "none", stroke: EYE_FILL, strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
/** Ink line drawn on the head (mouths, seams). */
export const INK_LINE = { fill: "none", stroke: INK, strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Line-only accessory: a dark outline under a light stroke, same sticker look as the filled shapes. */
export function Ln({ d, w = 2.5 }: { d: string; w?: number }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke={INK} strokeWidth={w + 3} />
      <path d={d} stroke={ACC} strokeWidth={w} />
    </g>
  );
}

/** Fine shapes, dropped for small sizes (`mini`) so the silhouette stays clean. */
export function Detail({ mini, children }: { mini: boolean; children: ReactNode }) {
  return mini ? null : <g data-detail="">{children}</g>;
}
