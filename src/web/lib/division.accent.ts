import type { DivisionView } from "../../server/divisions.types.ts";
import { DIVISION_COLORS } from "./divisions.view.ts";

// A division's accent colour on cards and the org header. A division with no colour of its own (most templates) still gets a
// stable one from its id, so teams are told apart at a glance; the name is always shown, so colour is never the only cue.

/** Colours a division without a chosen one cycles through (slate is the "none" look, so it is left out). */
const AUTO = ["blue", "green", "amber", "purple", "red"] as const;

/** Text colour class per colour key. */
const TEXT: Record<string, string> = {
  slate: "text-muted-foreground", blue: "text-blue-500", green: "text-green-500", amber: "text-amber-500", red: "text-red-500", purple: "text-purple-500",
};

/** The colour key a division shows: its own, slate for Default, else a stable pick from its id. */
export function accentKey(d: Pick<DivisionView, "id" | "color" | "implicit">): string {
  if (d.color && DIVISION_COLORS[d.color]) return d.color;
  if (d.implicit) return "slate";
  let h = 0;
  for (const c of d.id) h = (h * 7 + c.charCodeAt(0)) >>> 0;
  return AUTO[h % AUTO.length]!;
}

/** Tinted icon tile classes (background and text) of a division. */
export const accentTile = (d: Pick<DivisionView, "id" | "color" | "implicit">): string => DIVISION_COLORS[accentKey(d)]!.cls;

/** Colour of the division's picture in chips and rows (cards use the tinted icon tile). */
export const accentText = (d: Pick<DivisionView, "id" | "color" | "implicit">): string => TEXT[accentKey(d)]!;
