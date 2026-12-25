import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { useEffect, useState } from "react";
import { getJson } from "@/lib/api.client.ts";
import { botIcon, botName, isDivisionManager, managerPersona } from "@/lib/bot.persona.ts";
import { projectLabel } from "@/lib/managers.list.ts";
import { words } from "../../lang/lang.ts";

// Who a manager is, as people see it: the persona of its division's manager role (Max for Default), never a path or a session id.

const PERSONA_SAY = words(
  { mainAgent: "Main agent", teamManager: (team: string) => `${team} manager` },
  { mainAgent: "Agen utama", teamManager: (team) => `Manager ${team}` },
);
const SUFFIX = "-manager";
/** A folder privacy mode replaced with its `[path 1a2b3c4d]` name: never shown as a project. */
const MASKED = /^\[path\b/;

/** The project name a manager's folder shows as; null when privacy mode hid the folder (only `~/…` paths keep their name). */
export function projectOf(cwd: string): string | null {
  if (MASKED.test(cwd)) return null;
  const name = projectLabel(cwd, null).name;
  return MASKED.test(name) || name === "~" ? null : name;
}

/** The division a manager agent runs for: Default for `manager`, the division whose agent it is, else none (a custom main agent). */
export const teamOf = (agent: string, teams: readonly DivisionView[] = []): DivisionView | undefined =>
  teams.find((d) => d.agent === agent) ?? (agent === "manager" ? teams.find((d) => d.implicit) : undefined);

/** Role whose face and persona a manager wears: its division's base manager role, `manager` for any `<id>-manager`, else the agent itself. */
export function managerRole(agent: string, teams: readonly DivisionView[] = []): string {
  const team = teamOf(agent, teams);
  if (team) return team.manager;
  return agent === "manager" || agent.endsWith(SUFFIX) ? "manager" : agent;
}

/** A manager's face role, nickname, muted line ("Frontend manager · shop-web") and its own face (`icon`, a division manager's). */
export interface ManagerFace { role: string; nickname: string; line: string; team?: DivisionView; icon: string | null }

/** Face, nickname and line for a manager agent; `division` is the row's division name when the list is not loaded yet. */
export function managerFace(agent: string, project: string | null, teams: readonly DivisionView[] = [], division?: string | null): ManagerFace {
  const team = teamOf(agent, teams);
  const role = managerRole(agent, teams);
  const isManager = role === "manager" || agent.endsWith(SUFFIX) || !!team;
  const teamName = team ? (team.implicit ? "Default" : team.name) : division ?? (agent === "manager" ? "Default" : null);
  const what = !isManager ? PERSONA_SAY().mainAgent : teamName && teamName !== "Default" ? PERSONA_SAY().teamManager(teamName) : "Manager";
  if (project && MASKED.test(project)) project = null;
  // A division's manager goes by its own persona (name and face), so pass its agent name as the face role (BotIdentity and botIcon know it).
  const own = isDivisionManager(agent);
  const nickname = own ? managerPersona(agent).nickname : team ? botName(team.manager) : isManager ? managerPersona(agent).nickname : botName(agent);
  return { role: own ? agent : role, nickname, line: project ? `${what} · ${project}` : what, team, icon: own ? botIcon(agent) : null };
}

/** How long one `/api/divisions` answer serves every caller that asks for the same tick (header, Team tab, peek…). */
export const TEAMS_SHARE_MS = 5_000;
let shared: { tick: number; at: number; p: Promise<DivisionsResponse> } | null = null;

/** One request per tick for every component that needs the divisions at once; a failed one is not kept. */
export function sharedTeams(tick: number, fetch: () => Promise<DivisionsResponse> = () => getJson<DivisionsResponse>("/api/divisions"), now = Date.now()): Promise<DivisionsResponse> {
  if (shared && shared.tick === tick && now - shared.at < TEAMS_SHARE_MS) return shared.p;
  const p = fetch();
  shared = { tick, at: now, p };
  p.catch(() => { if (shared?.p === p) shared = null; });
  return p;
}

/** Every division (Default first in the API's order), for faces, rosters and colours; empty until loaded (or when it fails). */
export function useTeams(tick = 0): readonly DivisionView[] {
  const [teams, setTeams] = useState<readonly DivisionView[]>([]);
  useEffect(() => {
    let live = true;
    sharedTeams(tick).then((d) => live && setTeams(d.items), (e: unknown) => console.warn(`divisions unavailable: ${(e as Error).message}`));
    return () => { live = false; };
  }, [tick]);
  return teams;
}
