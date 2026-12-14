import { useState } from "react";
import { AgentChip, ModeChip, ModelChip } from "@/components/workspace.chips.tsx";
import { HowItWorks, TeamHero } from "@/components/workspace.hero.tsx";
import { TeamStarters } from "@/components/workspace.starters.tsx";
import { COMPOSER_ID, focusComposer, WorkspaceComposer, type ComposerInsert } from "@/components/workspace.composer.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { CapCard, HostDownCard, ProblemCard } from "@/components/workspace.states.tsx";
import { ManagersApiError, rename, whyOf } from "@/lib/managers.client.ts";
import { parseCap } from "@/lib/managers.list.ts";
import { setManagerModel } from "@/lib/smart.client.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import { sendWorkspaceMessage, setPermissionMode, startChat, type PermissionMode, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { classifyProblem, readLastModel, rememberModel, type AgentKey } from "@/lib/workspace.model.ts";
import { EMPTY_META } from "@/lib/workspace.meta.ts";
import { heroOf, pendingReason, placeholderFor, sendLabelFor, startersFor, teamCards, teamSpend } from "@/lib/workspace.hero.ts";
import { useHeroData } from "@/lib/workspace.hero.use.ts";

/** The composer this page had is replaced by the opened chat's: focus the new one as soon as it exists (a chat loads in well under 3 s). */
function handFocusOver(): void {
  const until = Date.now() + HANDOVER_MS;
  const tick = () => { focusComposer(); if (document.activeElement?.id !== COMPOSER_ID && Date.now() < until) setTimeout(tick, HANDOVER_STEP_MS); };
  setTimeout(tick, HANDOVER_STEP_MS);
}
/** After a team failed to start: the owner may send the same message to plain Claude instead, by choice. */
function PlainInstead({ name, onPick }: { name: string; onPick: () => void }) {
  return (
    <p className="text-sm text-muted-foreground">
      {name} could not start, so nothing was sent. Retry above, or{" "}
      <button type="button" onClick={onPick} className="rounded-sm font-medium text-foreground underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">send it to plain Claude instead</button>.
    </p>
  );
}

/** Longest chat title taken from the first message (the host accepts 60). */
const TITLE_MAX = 60;
const HANDOVER_MS = 3000;
const HANDOVER_STEP_MS = 50;

interface Props {
  root: WorkspaceRoot;
  /** Who answers the first message (`resolveAgent`); null while that is still being worked out, so Send waits. */
  agent: AgentKey | null;
  /** Text the box starts with (a draft carried over from another screen). */
  draft?: string;
  onDraft?: (text: string) => void;
  readOnly: boolean; insert?: ComposerInsert; onAgent: (key: AgentKey) => void; onChat: () => void; onBrowse?: () => void; /** Opens the sign-in sheet; `retry` runs once the sign-in finished. */ onSignIn?: (retry: () => void) => void;
}

/** The empty Workspace: the team that will work (switchable), the composer and starters from the team's roles. The chat is only started by the first message. */
export function NewChat({ root, agent, draft, onDraft, readOnly, insert, onAgent, onChat, onBrowse, onSignIn }: Props) {
  const attach = useAttachments(root.id);
  const [fill, setFill] = useState<{ text: string; n: number } | undefined>(() => (draft ? { text: draft, n: 1 } : undefined));
  const [model, setModel] = useState<string | undefined>(() => readLastModel(root.id));
  // null = the user did not pick one: the chat starts in the mode Claude Code is configured for (never overridden).
  const [mode, setMode] = useState<PermissionMode | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<{ detail: string; code?: string; down?: { stoppedByOwner: boolean }; retry: () => void; plain?: () => void } | null>(null);

  const cap = failed ? parseCap(failed.detail) : null;
  const data = useHeroData();
  // Not resolved yet: the loading hero (a team face, Send off), never plain Claude as a stand-in.
  const hero = agent ? heroOf(agent, data.snap) : heroOf("manager", undefined);
  const put = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));

  const start = async (text: string, images: { id: string }[], key: AgentKey | null = agent) => {
    if (!key) return;
    setStarting(true);
    setFailed(null);
    let started = false;
    try {
      const m = await startChat(root.id, key);
      started = true;
      if (model) await setManagerModel(m.id, model);
      if (mode) await setPermissionMode(m.id, mode);
      await sendWorkspaceMessage(m.id, text, images);
      const title = text.trim().replace(/\s+/g, " ").slice(0, TITLE_MAX);
      // The rail names a chat by its first message; a failed rename only leaves "New chat" there.
      if (title) await rename(m.id, title).catch((e: unknown) => console.warn(`chat title not set: ${whyOf(e)}`));
      onChat();
      location.hash = workspaceHref(root.id, m.id);
      handFocusOver();
    } catch (e) {
      const down = e instanceof ManagersApiError && e.startHost ? { stoppedByOwner: e.stoppedByOwner } : undefined;
      setFailed({ detail: whyOf(e), code: e instanceof ManagersApiError ? e.code : undefined, down, retry: () => void start(text, images, key),
        // Never switched on its own: plain Claude is offered, and only the owner's click picks it.
        plain: key === "claude" || started ? undefined : () => { onAgent("claude"); void start(text, images, "claude"); } });
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[8vh] pb-8 max-sm:pt-4">
      <div className="flex w-full max-w-[760px] flex-col gap-5 max-sm:gap-3">
        <TeamHero hero={hero} cards={teamCards(data.snap)} onPick={onAgent} busy={data.busy} spendUsd={hero.agent && data.snap ? teamSpend(data.roles, hero) : undefined} onAsk={put} />
        <HowItWorks />
        {failed?.down ? <HostDownCard cause={failed.detail} stoppedByOwner={failed.down.stoppedByOwner} canStart={!readOnly} onStarted={failed.retry} />
          : failed && cap ? <CapCard max={cap.max} onRetry={failed.retry} />
          : failed && <ProblemCard readOnly={readOnly} problem={classifyProblem(failed.code)} detail={failed.detail} onRetry={failed.retry} onSignIn={onSignIn && (() => onSignIn(failed.retry))} />}
        {failed?.plain && !failed.down && !cap && !readOnly && <PlainInstead name={hero.manager?.nickname ?? hero.name} onPick={failed.plain} />}
        <WorkspaceComposer
          onSend={(t, i) => void start(t, i)}
          working={false}
          starting={starting || hero.pending === "loading"}
          onStop={() => {}}
          onNewChat={() => put("")}
          meta={EMPTY_META}
          attach={attach}
          fill={fill}
          insert={insert}
          placeholder={placeholderFor(hero, root.name)}
          sendLabel={sendLabelFor(hero)}
          onBrowse={onBrowse}
          onDraft={onDraft}
          blockedReason={readOnly ? "This dashboard is read-only, so chats cannot be started here." : hero.pending === "unknown" ? pendingReason(hero) : undefined}
          chips={<>{agent && <AgentChip value={agent} cwd={root.id} confirm={false} onPick={onAgent} />}<ModelChip model={model} busy={false} onPick={(m) => { setModel(m ?? undefined); rememberModel(root.id, m); }} /><ModeChip mode={mode} onPick={setMode} /></>}
        />
        <TeamStarters starters={startersFor(hero, root.name)} onPick={put} />
      </div>
    </div>
  );
}
