import { personaOf } from "../../roles/roles.persona.ts";
import { roleColor } from "./color.tokens.ts";

export const AVATAR_KINDS = ["manager", "architect", "coder", "reviewer", "researcher", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic", "default"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/** Avatar kind for a role or agent name (case-insensitive). `main` is a manager only when `manager` is set; anything else (custom, Explore, general-purpose) is default. */
export function avatarKind(role: string, opts: { manager?: boolean } = {}): AvatarKind {
  const r = role.trim().toLowerCase();
  if (r === "main") return opts.manager ? "manager" : "default";
  return (AVATAR_KINDS as readonly string[]).includes(r) && r !== "default" ? (r as AvatarKind) : "default";
}

/** Tile tint: custom and built-in agents wear their hashed `--ext-*` hue (as RoleBadge does); a preset, main and a nameless one keep the tile as drawn (undefined). */
export function botFill(role: string, kind: AvatarKind): string | undefined {
  const name = role.trim();
  if (kind !== "default" || !name || name.toLowerCase() === "default") return undefined;
  const ext = roleColor(name).ext;
  return ext ? `var(--ext-${ext})` : undefined;
}

/** Accessible name: "Cody, the coder" for a preset, "<name> agent" for any other, "Agent" when there is no name. */
export function avatarLabel(role: string, kind: AvatarKind): string {
  const name = role.trim();
  if (kind !== "default") return `${personaOf(kind).nickname}, the ${kind}`;
  return name ? `${name} agent` : "Agent";
}

/** First letter shown on the badge of a person without a trade (custom and built-in agents); empty for main/subagent/unnamed. */
export function avatarLetter(role: string, kind: AvatarKind): string {
  const name = role.trim();
  if (kind !== "default" || !name || ["main", "subagent", "default"].includes(name.toLowerCase())) return "";
  return name[0]!.toUpperCase();
}
