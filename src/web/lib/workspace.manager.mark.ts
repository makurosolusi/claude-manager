import type { DivisionView } from "../../server/divisions.types.ts";
import { managerFace } from "@/components/managers.persona.ts";
import { accentDot, accentTile } from "./division.accent.ts";
import { isTeamAgent } from "./workspace.hero.ts";

/** Who runs a chat or session, as its row shows it: the manager's face, its division colour and the "Run by ..." words. */
export interface ManagerMark { role: string; icon: string | null; tile: string; dot: string; label: string; /** On the Default division: the chat row hides the mark (every chat is there) and the label rides the avatar tooltip. */ implicit: boolean }

const SUFFIX = "-manager";

/** The manager behind a chat's agent: `manager` is Max on Default, `<id>-manager` that division's manager; anything else (plain Claude) has none. */
export function managerMarkOf(agent: string | null | undefined, teams: readonly DivisionView[] = []): ManagerMark | null {
  if (!agent || !(isTeamAgent(agent) || teams.some((d) => d.agent === agent))) return null;
  const face = managerFace(agent, null, teams);
  const team = face.team;
  const implicit = agent === "manager";
  const id = team?.id ?? (implicit ? "default" : agent.replace(new RegExp(`${SUFFIX}$`), ""));
  const accent = { id, color: team?.color ?? null, implicit: team?.implicit ?? implicit };
  const division = accent.implicit ? "Default" : team?.name ?? id;
  return { role: face.role, icon: face.icon, tile: accentTile(accent), dot: accentDot(accent), label: `Run by ${face.nickname} · ${division}`, implicit: accent.implicit };
}
