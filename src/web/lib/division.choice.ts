import { useState } from "react";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { rereading, useApi } from "./api.client.ts";

/** Id of the implicit Default division (`DEFAULT_DIVISION_ID` of the server, repeated so the page does not import server config code). */
export const DEFAULT_DIVISION = "default";
const DEFAULT_AGENT = "manager";
const KEY =(cwd: string) => `cm.division.${cwd}`;

/** The division last started in `cwd`, or null; browser storage can be missing or blocked. */
export function lastDivision(cwd: string): string | null {
  try {
    return localStorage.getItem(KEY(cwd));
  } catch {
    return null;
  }
}

/** Remembers `id` as the last division started in `cwd` (best effort: this is a convenience, never state). */
export function rememberDivision(cwd: string, id: string): void {
  try {
    localStorage.setItem(KEY(cwd), id);
  } catch {
    // storage blocked or full: the next start just falls back to the project default
  }
}

/** The preselected division: the last one used in `cwd` if it still exists, else the project default, else Default. */
export function initialDivision(choices: DivisionChoices | undefined, cwd: string): string {
  const exists = (id: string | null | undefined): id is string => !!id && (id === DEFAULT_DIVISION || !!choices?.divisions.some((d) => d.id === id));
  const last = lastDivision(cwd);
  if (exists(last)) return last;
  return exists(choices?.projectDefault) ? choices.projectDefault : DEFAULT_DIVISION;
}

/** Who the new manager runs as: a typed agent other than `manager` wins, else the picked division, else the plain `manager` agent. */
export function startTarget(agent: string, division: string | undefined): { agent: string } | { division: string } {
  const name = agent.trim() || DEFAULT_AGENT;
  return name !== DEFAULT_AGENT || division === undefined ? { agent: name } : { division };
}

/**
 * Division choices for a folder and the picked value. `value` is undefined while no explicit division exists (nothing to choose, so
 * a start sends no division and behaves as before). `waits`: the choices are from before a reload, so no start goes out on them yet.
 */
export function useDivision(cwd: string) {
  const state = useApi<DivisionChoices>("/api/managers/divisions", cwd ? { cwd } : {});
  const { data } = state;
  const [picked, setPicked] = useState<{ cwd: string; id: string } | null>(null);
  const has = !!data && data.divisions.length > 0;
  const value = !has ? undefined : picked && picked.cwd === cwd ? picked.id : initialDivision(data, cwd);
  return { choices: data, value, waits: rereading(state), set: (id: string) => setPicked({ cwd, id }) };
}
