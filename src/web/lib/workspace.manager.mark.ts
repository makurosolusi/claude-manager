import type { DivisionView } from "../../server/divisions.types.ts";
import { managerFace } from "@/components/managers.persona.ts";
import { isTeamAgent } from "./workspace.hero.ts";

/** Who runs a chat or session, in the "Run by ..." words its row tells on hover. */
export interface ManagerMark { label: string }

const SUFFIX = "-manager";

/** The manager behind a chat's agent: `manager` is Max on Default, `<id>-manager` that division's manager; anything else (plain Claude) has none. */
export function managerMarkOf(agent: string | null | undefined, teams: readonly DivisionView[] = []): ManagerMark | null {
  if (!agent || !(isTeamAgent(agent) || teams.some((d) => d.agent === agent))) return null;
  const { nickname, team } = managerFace(agent, null, teams);
  const division = (team?.implicit ?? agent === "manager") ? "Default" : team?.name ?? agent.replace(new RegExp(`${SUFFIX}$`), "");
  return { label: `Run by ${nickname} · ${division}` };
}
