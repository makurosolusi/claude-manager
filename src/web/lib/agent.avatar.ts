import { BookKey, Briefcase, Code, FlaskConical, Pencil, Rocket, Search, TriangleRight, type LucideIcon } from "lucide-react";

export const AVATAR_KINDS = ["manager", "architect", "coder", "reviewer", "researcher", "writer", "steward", "releaser", "default"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

/** Corner badge icon per kind (manager also gets a tie, architect a hard hat, both drawn by the component). Default has none. */
export const AVATAR_BADGE: Partial<Record<AvatarKind, LucideIcon>> = {
  manager: Briefcase,
  architect: TriangleRight,
  coder: Code,
  reviewer: Search,
  researcher: FlaskConical,
  writer: Pencil,
  steward: BookKey,
  releaser: Rocket,
};

/** Avatar kind for a role or agent name (case-insensitive). `main` is a manager only when `manager` is set; anything else (custom, Explore, general-purpose) is default. */
export function avatarKind(role: string, opts: { manager?: boolean } = {}): AvatarKind {
  const r = role.trim().toLowerCase();
  if (r === "main") return opts.manager ? "manager" : "default";
  return (AVATAR_KINDS as readonly string[]).includes(r) && r !== "default" ? (r as AvatarKind) : "default";
}
