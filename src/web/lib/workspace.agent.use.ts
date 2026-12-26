import { useEffect, useState } from "react";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { rereading, useApi } from "./api.client.ts";
import { whyOf } from "./managers.client.ts";
import { migrateSavedAgents, newChatAgent, type TeamChoices } from "./workspace.agent.ts";
import { readLastAgent, rememberAgent, type AgentKey } from "./workspace.model.ts";
import { useKeyEffect } from "./key.effect.use.ts";

/**
 * The next new chat's agent in a project (see `resolveAgent`), the project's divisions, and `pick` for an explicit choice, which
 * is saved for that project. Teams of the project shown before (`stale`) are never used for this one. `waits`: the agent comes from
 * teams kept over a reload, so it is shown but no chat starts with it until they are read.
 */
export function useNewChatAgent(rootId: string | undefined, param: string | null) {
  useState(migrateSavedAgents); // once per page load, before the first saved pick is read; the flag makes it once ever
  // A pick made on this screen: it replaces the link's agent until the link changes (localStorage holds it across visits).
  const [picked, setPicked] = useState<{ root: string; key: AgentKey }>();
  useKeyEffect(() => setPicked(undefined), [param]);
  const state = useApi<DivisionChoices>("/api/managers/divisions", { cwd: rootId });
  const { error } = state;
  useEffect(() => { if (error) console.warn(`divisions unavailable for the new chat: ${whyOf(error)}`); }, [error]);
  const mine = state.stale ? undefined : state.data;
  const value: TeamChoices | undefined = error ? { ...(mine ?? { divisions: [] }), unverified: true } : mine;
  const agentWith = (choices?: TeamChoices) => newChatAgent(rootId, param, { choices: choices && { root: rootId, value: choices }, picked }, readLastAgent);
  const pick = (key: AgentKey) => {
    if (!rootId) return;
    rememberAgent(rootId, key);
    setPicked({ root: rootId, key });
  };
  return { agent: agentWith(value), waits: rereading(state) && agentWith() === null, pick, divisions: mine?.divisions ?? [] };
}
