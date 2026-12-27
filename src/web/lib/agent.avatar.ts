import { personaOf } from "../../roles/roles.persona.ts";
import type { BotId } from "../bots/bots.catalog.ts";
import { fnv1a32, NEUTRAL_ROLES } from "./color.tokens.ts";

export const AVATAR_KINDS = ["manager", "architect", "coder", "reviewer", "researcher", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic", "default"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/** Avatar kind for a role or agent name (case-insensitive). `main` is a manager only when `manager` is set; anything else (custom, Explore, general-purpose) is default. */
export function avatarKind(role: string, opts: { manager?: boolean } = {}): AvatarKind {
  const r = role.trim().toLowerCase();
  if (r === "main") return opts.manager ? "manager" : "default";
  return (AVATAR_KINDS as readonly string[]).includes(r) && r !== "default" ? (r as AvatarKind) : "default";
}

/** Words, English and Indonesian, that tell the trade in the name of an agent he made himself. */
const TRADE_WORDS: Partial<Record<BotId, string>> = {
  researcher: "research researcher riset peneliti data analyst analis",
  writer: "writer copywriter penulis blog content konten docs translator penerjemah",
  coder: "coder developer dev engineer programmer frontend backend builder",
  tester: "tester qa test penguji",
  reviewer: "reviewer review pemeriksa auditor",
  architect: "architect arsitek designer planner perancang",
  debugger: "debugger debug fixer",
  releaser: "release releaser deploy devops",
  seo: "seo marketing pemasaran",
  toolsmith: "tool tools automation",
  critic: "critic kritikus",
  steward: "admin config support",
};
const TRADES = new Map(Object.entries(TRADE_WORDS).flatMap(([trade, words]) => words.split(" ").map((word) => [word, trade as BotId] as const)));

/** The name of an agent that is not a preset, main, subagent or nameless; else empty. */
function ownName(role: string, kind: AvatarKind): string {
  const name = role.trim();
  const lower = name.toLowerCase();
  return kind !== "default" || lower === "default" || NEUTRAL_ROLES.includes(lower) ? "" : name;
}

/** The trade whose person an agent of his own is drawn as: the last whole word of the name that names one. */
export function avatarTrade(role: string, kind: AvatarKind): BotId | undefined {
  const words = ownName(role, kind).toLowerCase().split(/[-_.:/\s]+/);
  return TRADES.get(words.findLast((word) => TRADES.has(word)) ?? "");
}

/** What picks the look of an agent of his own: the same name in any letter case, the same face. */
export function avatarSeed(role: string, kind: AvatarKind): number | undefined {
  const name = ownName(role, kind);
  return name ? fnv1a32(name.toLowerCase()) : undefined;
}

/** Accessible name: "Cody, the coder" for a preset, "<name> agent" for any other, "Agent" when there is no name. */
export function avatarLabel(role: string, kind: AvatarKind): string {
  const name = role.trim();
  if (kind !== "default") return `${personaOf(kind).nickname}, the ${kind}`;
  return name ? `${name} agent` : "Agent";
}

/** First letter shown on the badge of a person without a trade (custom and built-in agents); empty for main/subagent/unnamed. */
export function avatarLetter(role: string, kind: AvatarKind): string {
  // By code point: half of an emoji draws as a broken character.
  return [...ownName(role, kind)][0]?.toUpperCase() ?? "";
}
