import type { PageOver } from "./browser.qc.dialog.ts";
import type { Fault, Gap, Named } from "./browser.qc.faults.ts";
import type { PageStart, Theme } from "./browser.qc.page.ts";

// The shapes the parts of `browser qc` hand to each other: what one view of a page gave, and what a whole run did.

export type HitKind = "sideways" | "zoomed" | "cut" | "covered" | "small" | "picture";

/** One fault on one element. `id` is the same for the same element in every view of a run. */
export interface Hit {
  kind: HitKind;
  id: number;
  /** Tag with its id or first class. */
  name: string;
  text: string;
  detail: string;
  /** The address of a picture that did not load, so its failed request is not told twice. */
  src?: string;
  /** It begins below the first screen. */
  below?: boolean;
}

export interface ViewFacts {
  hits: Hit[];
  /** Texts cut on purpose: an ellipsis, a line clamp, a fade or a "show more". */
  ellipsis: number;
  /** The time for one view ran out on a very long page: only its first part was looked at. */
  partial: boolean;
  /** More was under something than could be tried to be scrolled free. */
  untried: boolean;
  /** Pictures of this view that were still loading; `end` tells which of them turned out broken. */
  waits?: Pick<Hit, "id" | "below">[];
  /** A dialog or a layer open over the whole page: nothing behind it was looked at for "covered". */
  over: { kind: PageOver["kind"]; label: string } | null;
}

export const SIZES = { phone: [390, 844], tablet: [820, 1180], desktop: [1440, 900] } as const;
export type SizeName = keyof typeof SIZES;

export interface QcOpts {
  /** The address to check; without it the page that is open is checked, as it stands. */
  url?: string;
  /** The session shows that address already, so only the phone's tab opens it. */
  opened?: boolean;
  sizes: SizeName[];
  themes: Theme[];
  /** Where the picture of a view goes; null for none. */
  picture: ((theme: Theme, size: SizeName) => string) | null;
  /** True once the command was ended from outside: then only the put-back runs, as after a takeover. */
  isEnded?(): boolean;
}

/** `screen` is "width x height" as it was measured, "412x923" for a real phone's. */
export interface QcView { theme: Theme; size: SizeName; screen?: string }

export interface QcRun {
  page: Omit<PageStart, "began">;
  /** Both themes look the same, so only the first was checked. */
  same: boolean;
  /** The theme marks that had to be set because the page does not follow the system. */
  marks: string[];
  views: QcView[];
  faults: Fault[];
  /** Seen but no fault: texts with an ellipsis; texts whose contrast nobody could tell, how many of them over pictures, and the first. */
  counted: {
    ellipsis: number; unsure: number; onPictures?: number; first?: Named | null;
    /** At the end of the check: pictures still loading, and requests to the page's own server without an answer. */
    pictures?: number; requests?: number;
  };
  /** What lies over the whole page, so that nothing behind it could be judged. */
  over?: ViewFacts["over"];
  /** What was not judged to the end; the report calls none of those kinds fine. */
  unchecked: Gap[];
}

/** How the window stood before anything was changed. */
export interface Stance { began: number; width: number; height: number; scale: number; dark: boolean; calm: boolean }
