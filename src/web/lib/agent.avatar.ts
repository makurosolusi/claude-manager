import { personaOf } from "../../roles/roles.persona.ts";
import { roleColor } from "./color.tokens.ts";

export const AVATAR_KINDS = ["manager", "architect", "coder", "reviewer", "researcher", "writer", "steward", "releaser", "tester", "debugger", "default"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/** Eye shape and accessory per kind: the two features that make each bot recognisable without its colour. */
export const AVATAR_FACE: Record<AvatarKind, { eyes: string; accessory: string }> = {
  manager: { eyes: "round", accessory: "headset" },
  architect: { eyes: "square", accessory: "hardhat" },
  researcher: { eyes: "lens", accessory: "dish" },
  coder: { eyes: "chevrons", accessory: "headphones" },
  reviewer: { eyes: "brow", accessory: "monocle" },
  writer: { eyes: "happy", accessory: "quill" },
  steward: { eyes: "sleepy", accessory: "key" },
  releaser: { eyes: "tall", accessory: "helmet" },
  tester: { eyes: "ring", accessory: "goggles" },
  debugger: { eyes: "squint", accessory: "headlamp" },
  default: { eyes: "pill", accessory: "ball" },
};

/** Avatar kind for a role or agent name (case-insensitive). `main` is a manager only when `manager` is set; anything else (custom, Explore, general-purpose) is default. */
export function avatarKind(role: string, opts: { manager?: boolean } = {}): AvatarKind {
  const r = role.trim().toLowerCase();
  if (r === "main") return opts.manager ? "manager" : "default";
  return (AVATAR_KINDS as readonly string[]).includes(r) && r !== "default" ? (r as AvatarKind) : "default";
}

/** Head colour: the preset's own `--bot-*` token; custom and built-in agents wear their hashed `--ext-*` hue (as RoleBadge does); main/empty are grey. */
export function botFill(role: string, kind: AvatarKind): string {
  if (kind !== "default") return `var(--bot-${kind})`;
  const ext = roleColor(role.trim()).ext;
  return ext && role.trim() && role.trim().toLowerCase() !== "default" ? `var(--ext-${ext})` : "var(--bot-default)";
}

/** Accessible name: "Cody, the coder" for a preset, "<name> agent" for any other, "Agent" when there is no name. */
export function avatarLabel(role: string, kind: AvatarKind): string {
  const name = role.trim();
  if (kind !== "default") return `${personaOf(kind).nickname}, the ${kind}`;
  return name ? `${name} agent` : "Agent";
}

/** First letter shown on a default bot's screen (custom and built-in agents); empty for main/subagent/unnamed. */
export function avatarLetter(role: string, kind: AvatarKind): string {
  const name = role.trim();
  if (kind !== "default" || !name || ["main", "subagent", "default"].includes(name.toLowerCase())) return "";
  return name[0]!.toUpperCase();
}
