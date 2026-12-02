import { BookOpen, Code, FlaskConical, Layers, Palette, Rocket, Server, Shield, type LucideIcon } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";

/** Icons an owner can give a division; the key is what `icon` stores. */
export const DIVISION_ICONS: Record<string, LucideIcon> = { layers: Layers, palette: Palette, server: Server, book: BookOpen, rocket: Rocket, shield: Shield, flask: FlaskConical, code: Code };
/** Template id -> icon key, used while the owner has not picked one. */
const TEMPLATE_ICON: Record<string, string> = { "software-delivery": "layers", frontend: "palette", backend: "server", docs: "book", "ops-release": "rocket", security: "shield", rnd: "flask" };

/** Accent per colour key: a tinted disc for the card icon (text and background, light and dark). */
export const DIVISION_COLORS: Record<string, string> = {
  slate: "bg-muted text-foreground",
  blue: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  green: "bg-green-500/15 text-green-700 dark:text-green-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  purple: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
};

/** Security team label -> chip classes; the label text is always shown, colour is never the only cue. */
export const TEAM_CHIP: Record<string, string> = {
  red: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  blue: "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  purple: "border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300",
  white: "border-border bg-background text-foreground",
  yellow: "border-yellow-500/40 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300",
  green: "border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-300",
  orange: "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300",
};
export const TEAM_CHIP_FALLBACK = "border-border bg-muted text-foreground";

export const iconOf = (d: Pick<DivisionView, "icon" | "template">): LucideIcon =>
  DIVISION_ICONS[d.icon ?? ""] ?? DIVISION_ICONS[TEMPLATE_ICON[d.template ?? ""] ?? "layers"]!;
export const colorOf = (d: Pick<DivisionView, "color">): string => DIVISION_COLORS[d.color ?? ""] ?? DIVISION_COLORS.slate!;

/** Agents on a roster against the limits, in words: "9 agents", "16 agents, over the 15 we recommend". */
export function rosterText(n: number, limits: { warn: number; max: number }): string {
  const base = `${n} agent${n === 1 ? "" : "s"}`;
  return n > limits.warn ? `${base}, over the ${limits.warn} we recommend (limit ${limits.max})` : `${base} (limit ${limits.max})`;
}

/** URL-safe division id from a display name ("My Team" -> "my-team"); at most 31 characters, starts with a letter. */
export const idFromName = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 31).replace(/-+$/, "");

/** Warning shown with the approved-scope field: red-team agents get no work without one. */
export const SCOPE_WARNING = "Red-team agents get no work until you write an approved scope here: what they may test, when, and with which techniques. The manager quotes it in every brief to a red agent.";
