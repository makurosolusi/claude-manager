import { BookOpen, Code, FlaskConical, Layers, Palette, Rocket, Server, Shield, type LucideIcon } from "lucide-react";
import type { ManagerRecord } from "../../host/host.types.ts";
import { PERSONAS } from "../../roles/roles.persona.ts";
import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";

/** Icons an owner can give a division; the key is what `icon` stores, `label` what the picker says. */
export const DIVISION_ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  layers: { icon: Layers, label: "Layers" }, palette: { icon: Palette, label: "Design" }, server: { icon: Server, label: "Server" },
  book: { icon: BookOpen, label: "Docs" }, rocket: { icon: Rocket, label: "Release" }, shield: { icon: Shield, label: "Security" },
  flask: { icon: FlaskConical, label: "Research" }, code: { icon: Code, label: "Code" },
};
/** Template id -> icon key, used while the owner has not picked one. */
const TEMPLATE_ICON: Record<string, string> = { "software-delivery": "layers", frontend: "palette", backend: "server", docs: "book", "ops-release": "rocket", security: "shield", rnd: "flask" };

/** Accent per colour key: a tinted disc for the icon (text and background, light and dark), plus its name. */
export const DIVISION_COLORS: Record<string, { cls: string; label: string }> = {
  slate: { cls: "bg-muted text-foreground", label: "Slate" },
  blue: { cls: "bg-blue-500/15 text-blue-700 dark:text-blue-300", label: "Blue" },
  green: { cls: "bg-green-500/15 text-green-700 dark:text-green-300", label: "Green" },
  amber: { cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300", label: "Amber" },
  red: { cls: "bg-red-500/15 text-red-700 dark:text-red-300", label: "Red" },
  purple: { cls: "bg-purple-500/15 text-purple-700 dark:text-purple-300", label: "Purple" },
};

/** Security team label -> chip classes; the label text is always shown, colour is never the only cue. */
const TEAM_CHIP: Record<string, string> = {
  red: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  blue: "border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300",
  purple: "border-purple-500/40 bg-purple-500/10 text-purple-700 dark:text-purple-300",
  white: "border-border bg-background text-foreground",
  yellow: "border-yellow-500/40 bg-yellow-500/10 text-yellow-700 dark:text-yellow-300",
  green: "border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-300",
  orange: "border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300",
};
export const teamChip = (label: string): string => TEAM_CHIP[label] ?? "border-border bg-muted text-foreground";

/** Icon key shown for a division or template: the picked one, else the template's, else Layers. */
export const iconKeyOf = (d: { icon?: string | null; template?: string | null }): string =>
  d.icon && DIVISION_ICONS[d.icon] ? d.icon : TEMPLATE_ICON[d.template ?? ""] ?? "layers";
export const iconOf = (d: { icon?: string | null; template?: string | null }): LucideIcon => DIVISION_ICONS[iconKeyOf(d)]!.icon;
export const colorOf = (d: { color?: string | null }): string => (DIVISION_COLORS[d.color ?? ""] ?? DIVISION_COLORS.slate!).cls;

/** Default first, then the other divisions in the order the API sends them. */
export const defaultFirst = <T extends Pick<DivisionView, "implicit">>(divisions: readonly T[]): T[] => [...divisions].sort((a, b) => Number(b.implicit) - Number(a.implicit));

/** "1 agent", "6 agents". */
export const agentsText = (n: number): string => `${n} agent${n === 1 ? "" : "s"}`;

/** Hint under a roster being picked: the hard limit at `max`, the token cost past `warn`, else null. */
export function rosterHint(n: number, limits: { warn: number; max: number }): string | null {
  if (n >= limits.max) return `Divisions can have up to ${limits.max} agents.`;
  if (n > limits.warn) return `${agentsText(n)}. We recommend ${limits.warn} or fewer: each costs tokens every turn.`;
  return null;
}

/** URL-safe division id from a display name ("My Team" -> "my-team"); at most 31 characters, starts with a letter. */
export const idFromName = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 31).replace(/-+$/, "");

/** First id not taken (and not "default"): `base`, then `base-2`, `base-3`... An empty base becomes "team". */
export function freeId(base: string, taken: ReadonlySet<string>): string {
  const b = base || "team";
  for (let n = 1; ; n++) {
    const id = n === 1 ? b : `${b.slice(0, 28)}-${n}`;
    if (!taken.has(id) && id !== "default") return id;
  }
}

/** One-line job of a pool agent: the preset's tagline, else its own description. */
export const jobOf = (p: Pick<PoolAgent, "name" | "description" | "kind">): string =>
  (p.kind === "preset" && Object.hasOwn(PERSONAS, p.name) ? PERSONAS[p.name]!.tagline : p.description) || "";

/** Divisions whose team has security labels get the approved-scope field. */
export const isSecurity = (d: Pick<DivisionView, "template" | "labels">): boolean => d.template === "security" || Object.values(d.labels).includes("red");

/** A manager still running (an ended or suspended one is not). */
export const isRunning = (m: Pick<ManagerRecord, "status">): boolean => m.status !== "exited" && m.status !== "suspended";

/** The managers list: undefined while loading, null when it failed or the host is down (that answer has no `managers`). */
export const managerRows = <T,>(s: { data?: { managers?: T[] }; error?: Error }): T[] | null | undefined =>
  s.error ? null : s.data === undefined ? undefined : (s.data.managers ?? null);

/** Managers still running as `agent`. */
export const runningFor = (rows: readonly Pick<ManagerRecord, "agent" | "status">[], agent: string): number =>
  rows.filter((m) => m.agent === agent && isRunning(m)).length;

/** Text of a 412 on the Divisions pages: the page reloads, the owner tries again. */
export const STALE_TEXT = "Could not save. Divisions changed in another tab or the CLI. Reloaded the latest version; try again.";

/** Warning shown with the approved-scope field: red-team agents get no work without one. */
export const SCOPE_WARNING = "Red-team agents get no work until you write an approved scope here: what they may test, when, and with which techniques. The manager quotes it in every brief to a red agent.";

/** Note on Default's Team tab (its purpose already says it is the plain manager's team): new agents do not join on their own. */
export const DEFAULT_NOTE = "Agents you create or install join no team until you add them here or to a division.";

/** Editable fields of a division's Settings tab. */
export interface DivisionDraft { name: string; purpose: string; icon: string; color: string; scope: string }

/** The saved values of `d` as a draft. */
export const draftOf = (d: DivisionView): DivisionDraft => ({ name: d.name, purpose: d.purpose, icon: iconKeyOf(d), color: d.color ?? "slate", scope: d.scope });

/** True when `v` differs from what is saved (surrounding spaces do not count: Save trims them). */
export const draftDirty = (v: DivisionDraft, d: DivisionView): boolean => {
  const saved = draftOf(d);
  return (Object.keys(saved) as (keyof DivisionDraft)[]).some((k) => v[k].trim() !== saved[k].trim());
};

/** Inline error of the name field, or null: required, and not the name of another division (Default included). */
export function nameError(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return "Give the division a name.";
  return others.some((o) => o.trim().toLowerCase() === n.toLowerCase()) ? `A division named ${n} already exists.` : null;
}
