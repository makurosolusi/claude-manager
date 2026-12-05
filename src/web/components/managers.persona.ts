import type { DivisionsResponse, DivisionView } from "../../server/divisions.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { botName, managerPersona } from "@/lib/bot.persona.ts";

// Who a manager is, as people see it: the persona of its division's manager role (Max for Default), never a path or a session id.

const SUFFIX = "-manager";

/** The division a manager agent runs for: Default for `manager`, the division whose agent it is, else none (a custom main agent). */
export const teamOf = (agent: string, teams: readonly DivisionView[] = []): DivisionView | undefined =>
  teams.find((d) => d.agent === agent) ?? (agent === "manager" ? teams.find((d) => d.implicit) : undefined);

/** Role whose face and persona a manager wears: its division's base manager role, `manager` for any `<id>-manager`, else the agent itself. */
export function managerRole(agent: string, teams: readonly DivisionView[] = []): string {
  const team = teamOf(agent, teams);
  if (team) return team.manager;
  return agent === "manager" || agent.endsWith(SUFFIX) ? "manager" : agent;
}

/** A manager's face role, nickname and muted line ("Frontend manager · shop-web"). */
export interface ManagerFace { role: string; nickname: string; line: string; team?: DivisionView }

/** Face, nickname and line for a manager agent; `division` is the row's division name when the list is not loaded yet. */
export function managerFace(agent: string, project: string | null, teams: readonly DivisionView[] = [], division?: string | null): ManagerFace {
  const team = teamOf(agent, teams);
  const role = managerRole(agent, teams);
  const isManager = role === "manager" || agent.endsWith(SUFFIX) || !!team;
  const teamName = team ? (team.implicit ? "Default" : team.name) : division ?? (agent === "manager" ? "Default" : null);
  const what = isManager ? `${teamName && teamName !== "Default" ? `${teamName} manager` : "Manager"}` : "Main agent";
  const nickname = team ? botName(team.manager) : isManager ? managerPersona(agent).nickname : botName(agent);
  return { role, nickname, line: project ? `${what} · ${project}` : what, team };
}

/** Every division (Default first in the API's order), for faces, rosters and colours; empty until loaded. */
export function useTeams(tick = 0): readonly DivisionView[] {
  return useApi<DivisionsResponse>("/api/divisions", {}, tick).data?.items ?? [];
}
