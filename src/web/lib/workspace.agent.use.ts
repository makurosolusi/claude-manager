import { useEffect, useState } from "react";
import type { DivisionChoices } from "../../server/managers.types.ts";
import { getDivisionChoices, whyOf } from "./managers.client.ts";
import { resolveAgent } from "./workspace.agent.ts";
import { readLastAgent, rememberAgent, type AgentKey } from "./workspace.model.ts";

type Choices = DivisionChoices & { unverified?: true };

/**
 * The next new chat's agent in a project (see `resolveAgent`), the project's divisions, and `pick` for an explicit choice, which
 * is saved for that project. Choices are kept with the project they were read for, so a switch never shows the previous one's.
 */
export function useNewChatAgent(rootId: string | undefined, param: string | null) {
  const [choices, setChoices] = useState<{ root: string | undefined; value: Choices }>();
  // A pick made on this screen: it replaces the link's agent until the link changes (localStorage holds it across visits).
  const [picked, setPicked] = useState<{ root: string; key: AgentKey }>();
  useEffect(() => setPicked(undefined), [param]);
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
  const own = picked && picked.root === rootId ? picked.key : undefined;
  const agent = rootId ? resolveAgent({ param: own ? null : param, saved: own ?? readLastAgent(rootId), choices: mine }) : null;
  const pick = (key: AgentKey) => {
    if (!rootId) return;
    rememberAgent(rootId, key);
    setPicked({ root: rootId, key });
  };
  return { agent, pick, divisions: mine?.divisions ?? [] };
}
