import { useCallback, useEffect, useRef, useState } from "react";
import { Check } from "lucide-react";
import type { AgentRow, AgentsResponse, AgentWriteResult } from "../../server/agents.types.ts";
import { BOT_LABEL, parseBotRef } from "@/bots/index.ts";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { properName } from "@/components/tier.card.tsx";
import { Toast } from "@/components/toaster.tsx";
import { toFailure, useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { AGENTS_PATH } from "@/lib/agents.table.ts";
import { botName } from "@/lib/bot.persona.ts";
import { copyText } from "@/lib/copy.text.ts";
import { FACES_SAY } from "@/lib/faces.words.ts";

const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";

/** Where "New agent…" goes: the create form with the face already picked. */
export const newAgentHref = (face: string): string => `#${AGENTS_PATH}?new=1&icon=${encodeURIComponent(face)}`;

const shownName = (a: Pick<AgentRow, "name" | "kind">): string => properName(a.name, botName(a.name, a.kind === "external" ? undefined : a.kind));

const patchFace = (agent: string, body: { icon: string } | { reset: ["icon"] }, etag: string) =>
  sendJson<AgentWriteResult>("PATCH", `/api/agents/${encodeURIComponent(agent)}`, body, etag);

/** Gives `agent` the face; `undo` puts back exactly what it had before: its own face, or none. */
export async function wearFace(agent: Pick<AgentRow, "name" | "icon" | "customized">, face: string, etag: string) {
  const saved = await patchFace(agent.name, { icon: face }, etag);
  const before = agent.customized.includes("icon") && agent.icon ? { icon: agent.icon } : { reset: ["icon"] as ["icon"] };
  return { agent: saved.agent, etag: saved.etag, undo: (at: string) => patchFace(agent.name, before, at) };
}

interface MenuProps {
  face: string;
  /** undefined while loading or when the list could not be read. */
  agents: readonly AgentRow[] | undefined;
  error?: string;
  /** null while unknown: like read-only, only the name can be copied. */
  write: boolean | null;
  onUse: (agent: AgentRow) => void;
  onCopy: () => void;
  onRetry: () => void;
}

/** The menu of one face: the owner's agents to give it to, a new agent, and its name. Agents from files and plugins can't be changed. */
export function FaceMenu({ face, agents, error, write, onUse, onCopy, onRetry }: MenuProps) {
  const t = FACES_SAY();
  const team = agents?.filter((a) => a.kind !== "external");
  return (
    <div role="menu" aria-label={t.menu(face)} className="flex w-64 max-w-full flex-col py-1">
      {write === true && (
        <>
          <p className="px-3 py-1 text-xs font-medium text-muted-foreground">{t.useFor}</p>
          {team ? team.map((a) => {
            const name = shownName(a);
            return (
              <button key={a.name} type="button" role="menuitem" disabled={a.icon === face} className={ITEM} onClick={(e) => closeMenu(e, () => onUse(a))}>
                <span className="truncate">{name}</span>
                {name !== a.name && <code className="truncate font-mono text-xs text-muted-foreground">{a.name}</code>}
                {a.icon === face && <><Check aria-hidden className="ml-auto size-4 shrink-0" /><span className="sr-only">{t.wears}</span></>}
              </button>
            );
          }) : error ? (
            <>
              <p role="alert" className="px-3 py-1 text-sm text-tone-danger-fg">{t.loadFailed(error)}</p>
              <button type="button" role="menuitem" className={ITEM} onClick={onRetry}>{t.tryAgain}</button>
            </>
          ) : <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{t.loading}</p>}
          <a role="menuitem" href={newAgentHref(face)} className={ITEM} onClick={(e) => closeMenu(e, () => {})}>{t.newAgent}</a>
          {agents?.some((a) => a.kind === "external") && <p className="px-3 py-1 text-xs text-muted-foreground">{t.external}</p>}
        </>
      )}
      <div className={write === true ? "mt-1 flex flex-col border-t pt-1" : "flex flex-col"}>
        <button type="button" role="menuitem" className={ITEM} onClick={(e) => closeMenu(e, onCopy)}>{t.copyName}</button>
      </div>
    </div>
  );
}

interface Said { key: number; text: string; undo?: () => void }

/** The agents and writes behind every face's menu, with the toast (and Undo) of the last change. */
export function useFaces(dataVersion: number) {
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry((n) => n + 1), []);
  const { data, error } = useApi<AgentsResponse>("/api/agents", {}, dataVersion + retry);
  const write = useWriteMode();
  // The newest etag and rows: a second change can come before the list is read again.
  const etag = useRef("");
  const saved = useRef(new Map<string, AgentRow>());
  useEffect(() => {
    if (!data) return;
    etag.current = data.etag;
    saved.current.clear();
  }, [data?.etag]);
  const [said, setSaid] = useState<Said | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const close = useCallback(() => setSaid(null), []);
  const closeProblem = useCallback(() => setProblem(null), []);
  const say = (text: string, undo?: () => void) => setSaid((last) => ({ key: (last?.key ?? 0) + 1, text, undo }));
  const why = (e: unknown) => toFailure(e).text;

  const use = async (agent: AgentRow, face: string) => {
    const name = shownName(agent);
    setProblem(null);
    try {
      const done = await wearFace(saved.current.get(agent.name) ?? agent, face, etag.current);
      etag.current = done.etag;
      saved.current.set(agent.name, done.agent);
      const chosen = parseBotRef(face);
      say(FACES_SAY().wearing(name, chosen ? BOT_LABEL[chosen.id] : face), () => {
        done.undo(etag.current).then(
          (back) => { etag.current = back.etag; saved.current.set(agent.name, back.agent); },
          (e: unknown) => setProblem(FACES_SAY().undoFailed(name, why(e))),
        ).finally(reload);
      });
    } catch (e) {
      setProblem(FACES_SAY().saveFailed(name, why(e)));
    } finally {
      reload();
    }
  };
  const copy = async (face: string) => {
    setProblem(null);
    try {
      await copyText(face);
      say(FACES_SAY().copiedName(face));
    } catch (e) {
      setProblem(FACES_SAY().copyFailed(why(e)));
    }
  };
  const toast = (
    <>
      {said && <Toast key={said.key} tone="success" onClose={close} action={said.undo ? { label: FACES_SAY().undo, onClick: said.undo } : undefined}>{said.text}</Toast>}
      {problem && <Toast tone="danger" onClose={closeProblem}>{problem}</Toast>}
    </>
  );
  return { agents: data?.items, error: error?.message, write, use, copy, reload, toast };
}
