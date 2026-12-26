import { useEffect, useState } from "react";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { getDivisionChoices, whyOf } from "./managers.client.ts";
import { migrateSavedAgents, newChatAgent } from "./workspace.agent.ts";
import { readLastAgent, rememberAgent, type AgentKey } from "./workspace.model.ts";
import { useKeyEffect } from "./key.effect.use.ts";

type Choices = DivisionChoices & { unverified?: true };

/**
 * The next new chat's agent in a project (see `resolveAgent`), the project's divisions, and `pick` for an explicit choice, which
 * is saved for that project. Choices are kept with the project they were read for, so a switch never shows the previous one's.
 */
export function useNewChatAgent(rootId: string | undefined, param: string | null) {
  useState(migrateSavedAgents); // once per page load, before the first saved pick is read; the flag makes it once ever
  const [choices, setChoices] = useState<{ root: string | undefined; value: Choices }>();
  // A pick made on this screen: it replaces the link's agent until the link changes (localStorage holds it across visits).
  const [picked, setPicked] = useState<{ root: string; key: AgentKey }>();
  useKeyEffect(() => setPicked(undefined), [param]);
  useEffect(() => {
    let alive = true;
    getDivisionChoices(rootId).then(
      (value) => { if (alive) setChoices({ root: rootId, value }); },
      (e: unknown) => {
        console.warn(`divisions unavailable for the new chat: ${whyOf(e)}`);
        if (alive) setChoices({ root: rootId, value: { divisions: [], unverified: true } });
      },
    );
    return () => { alive = false; };
  }, [rootId]);
  const mine = choices && choices.root === rootId ? choices.value : undefined;
  const agent = newChatAgent(rootId, param, { choices, picked }, (id) => readLastAgent(id));
  const pick = (key: AgentKey) => {
    if (!rootId) return;
    rememberAgent(rootId, key);
    setPicked({ root: rootId, key });
  };
  return { agent, pick, divisions: mine?.divisions ?? [] };
}
