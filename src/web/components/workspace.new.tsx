import { useEffect, useState } from "react";
import { shiftMarks, withoutMarks } from "../../attachments/picture.marks.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { ChatOptions } from "@/components/workspace.chips.tsx";
import { HostDownBar, useHostState } from "@/components/workspace.host.bar.tsx";
import { HowItWorks, TeamHero } from "@/components/workspace.hero.tsx";
import { TeamStarters } from "@/components/workspace.starters.tsx";
import { PastWork, useDraftText } from "@/components/request.similar.tsx";
import { COMPOSER_ID, focusComposer, WorkspaceComposer, type ComposerFill, type ComposerInsert } from "@/components/workspace.composer.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { SignInCard, signInReason, type SignInGate } from "@/components/workspace.signin.tsx";
import { CapCard, ProblemCard } from "@/components/workspace.states.tsx";
import { parseCap } from "@/lib/managers.list.ts";
import { touchScreen } from "@/lib/first.field.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import type { PermissionMode, WorkspaceRoot } from "@/lib/workspace.client.ts";
import { newChatDraftKey } from "@/lib/chat.draft.ts";
import type { DraftCarry } from "@/lib/workspace.draft.ts";
import { existingActions, failureActions, startFirstChat, type StartFailure } from "@/lib/workspace.new.start.ts";
import { ManagerExistsDialog } from "@/components/manager.exists.dialog.tsx";
import { classifyProblem, readLastModel, rememberModel, type AgentKey } from "@/lib/workspace.model.ts";
import { newChatHandlers } from "@/lib/workspace.commands.run.ts";
import { readLastEffort, rememberEffort } from "@/lib/workspace.effort.ts";
import { EMPTY_META } from "@/lib/workspace.meta.ts";
import type { DraftImage } from "@/lib/chat.draft.ts";
import { heroOf, pendingReason, placeholderFor, startersFor, teamCards, teamSpend } from "@/lib/workspace.hero.ts";
import { useHeroData } from "@/lib/workspace.hero.use.ts";
import { words } from "../../lang/lang.ts";

/** The composer this page had is replaced by the opened chat's: focus the new one as soon as it exists (a chat loads in well under 3 s). */
function handFocusOver(): void {
  const until = Date.now() + HANDOVER_MS;
  const tick = () => { focusComposer(); if (document.activeElement?.id !== COMPOSER_ID && Date.now() < until) setTimeout(tick, HANDOVER_STEP_MS); };
  setTimeout(tick, HANDOVER_STEP_MS);
}
/** After a team failed to start: the owner may send this one message to plain Claude instead, by choice; the pick is not saved. */
function PlainInstead({ name, onPick }: { name: string; onPick: () => void }) {
  const t = SAY();
  return (
    <p className="text-sm text-muted-foreground">
      {t.failed(name)}{" "}
      <button type="button" onClick={onPick} className="rounded-sm font-medium text-foreground underline underline-offset-2 hover:no-underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{t.plain}</button> {t.stays}
    </p>
  );
}

const SAY = words(
  { failed: (name: string) => `${name} could not start, so nothing was sent. Retry above, or`, plain: "send this message to plain Claude instead", stays: "(your team stays the default here).", readOnly: "This dashboard is read-only, so chats cannot be started here." },
  { failed: (name) => `${name} tidak bisa dimulai, jadi tidak ada yang terkirim. Coba lagi di atas, atau`, plain: "kirim pesan ini ke Claude biasa", stays: "(tim Anda tetap jadi pilihan utama di sini).", readOnly: "Dashboard ini hanya bisa dibaca, jadi chat tidak bisa dimulai di sini." },
);

const HANDOVER_MS = 3000;
const HANDOVER_STEP_MS = 50;

interface Props {
  root: WorkspaceRoot;
  /** Who answers the first message (`resolveAgent`); null while that is still being worked out, so Send waits. */
  agent: AgentKey | null;
  /** `agent` comes from teams kept over a reload: it is shown, and Send waits until they are read. */
  agentWaits?: boolean;
  /** Text the box starts with (a draft carried over by Open folder). */
  draft?: string;
  /** Told what is typed, that the carried text was taken (mount) and that this screen went away (unmount). */
  carry?: Pick<DraftCarry, "typed" | "settled" | "left">;
  readOnly: boolean; insert?: ComposerInsert; onAgent: (key: AgentKey) => void; onChat: () => void; onBrowse?: () => void; /** Opens the sign-in sheet; `retry` runs once the sign-in finished. */ onSignIn?: (retry: () => void) => void;
  signInGate?: SignInGate;
}

/** The empty Workspace: the team that will work (switchable), the composer and starters from the team's roles. The chat is only started by the first message. */
export function NewChat({ root, agent, agentWaits = false, draft, carry, readOnly, insert, onAgent, onChat, onBrowse, onSignIn, signInGate }: Props) {
  const attach = useAttachments(root.id);
  const [fill, setFill] = useState<ComposerFill | undefined>(() => (draft ? { text: draft, n: 1 } : undefined));
  const [model, setModel] = useState<string | undefined>(() => readLastModel(root.id));
  const [effort, setEffort] = useState(() => readLastEffort(root.id));
  // null = the user did not pick one: the chat starts in the mode Claude Code is configured for (never overridden).
  const [mode, setMode] = useState<PermissionMode | null>(null);
  /** "Don't ask" for the first task only; `mode` stays the one it goes back to. */
  const [taskOnly, setTaskOnly] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<(StartFailure & ReturnType<typeof failureActions> & { exists?: ReturnType<typeof existingActions>; cancel?: () => void }) | null>(null);

  useEffect(() => { carry?.settled(); return () => carry?.left(); }, []);
  useEffect(() => {
    const at = document.activeElement;
    // After New chat or /clear he types at once. Whoever is elsewhere on the page keeps his place, and a touch screen its keyboard down.
    if (!touchScreen() && (!at || at === document.body || at.matches("[data-new-chat]"))) focusComposer();
  }, []);
  const cap = failed ? parseCap(failed.detail) : null;
  const data = useHeroData();
  const host = useHostState();
  const typing = useDraftText();
  // Not resolved yet: the loading hero (a team face, Send off), never plain Claude as a stand-in.
  const hero = agent ? heroOf(agent, data.snap) : heroOf("manager", undefined);
  // Plain Claude needs no team; a team from before a reload is only shown until it is read.
  const waits = hero.pending === "loading" || agentWaits || (agent !== "claude" && data.waits);
  const put = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }));
  const commands = newChatHandlers({ rootId: root.id, readOnly, setModel, setEffort, setPlan: () => { setTaskOnly(false); setMode("plan"); } });

  /** Resolves true once the chat started (the box's saved draft goes then). */
  const start = async (text: string, images: DraftImage[], key: AgentKey | null = agent, confirmNew = false): Promise<boolean> => {
    if (!key) return false;
    setStarting(true);
    setFailed(null);
    const r = await startFirstChat(root.id, key, { text, images, model, effort, mode, taskOnly, confirmNew });
    setStarting(false);
    if (!r.ok && r.failure.down) {
      // Nothing runs that could take it: the message goes back into the box, and the bar over the box says why.
      refreshInbox();
      const before = attach.restore(images);
      setFill((f) => ({ text: shiftMarks(text, images.length, before), n: (f?.n ?? 0) + 1, prefix: true, gap: "\n" }));
      return false;
    }
    if (!r.ok) {
      const exists = r.failure.existing && existingActions(r.failure.existing, { text, images }, (id) => { location.hash = workspaceHref(root.id, id); handFocusOver(); }, () => void start(text, images, key, true));
      setFailed({ ...r.failure, ...failureActions(r.failure, (k) => void start(text, images, k)), ...(exists ? { exists, cancel: () => { setFailed(null); put(text); attach.restore(images); } } : {}) });
      return false;
    }
    onChat();
    location.hash = workspaceHref(root.id, r.id);
    handFocusOver();
    return true;
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pt-[8vh] pb-8 max-sm:pt-4">
      <div className="flex w-full max-w-[760px] flex-col gap-5 max-sm:gap-3">
        <TeamHero hero={hero} cards={teamCards(data.snap)} onPick={onAgent} busy={data.busy} spendUsd={hero.agent && data.snap ? teamSpend(data.roles, hero) : undefined} onAsk={put} />
        {/* The hint strip through the composer is one stack the floating companion dodges (companion.layer.tsx). */}
        <div data-composer-stack="" className="flex flex-col gap-5 max-sm:gap-3">
        <HowItWorks />
        <ManagerExistsDialog existing={failed?.existing ?? null} onOpen={() => failed?.exists?.open()} onAnother={() => failed?.exists?.another()} onCancel={() => failed?.cancel?.()} />
        {failed?.existing ? null : failed && cap ? <CapCard max={cap.max} onRetry={failed.retry} />
          : failed && <ProblemCard readOnly={readOnly} problem={classifyProblem(failed.code)} detail={failed.detail} onRetry={failed.retry} onSignIn={onSignIn && (() => onSignIn(failed.retry))} />}
        {failed?.plain && !failed.existing && !cap && !readOnly && <PlainInstead name={hero.manager?.nickname ?? hero.name} onPick={failed.plain} />}
        <HostDownBar host={host} canStart={!readOnly} />
        <SignInCard gate={signInGate} />
        <PastWork draft={typing} project={root.id} />
        <WorkspaceComposer
          draftKey={newChatDraftKey(root.id)}
          onSend={(t, i) => start(t, i)}
          working={false}
          starting={starting || waits}
          onStop={() => {}}
          onNewChat={() => put("")}
          meta={EMPTY_META}
          attach={attach}
          fill={fill}
          insert={insert}
          commands={commands}
          placeholder={placeholderFor(hero, root.name)}
          onBrowse={onBrowse}
          onDraft={(t) => { typing.type(t); carry?.typed(withoutMarks(t)); }} // the pictures stay in this folder's own draft
          blockedReason={readOnly ? SAY().readOnly : signInReason(signInGate) ?? (hero.pending === "unknown" ? pendingReason(hero) : undefined)}
          options={<ChatOptions role={agent && { value: agent, cwd: root.id, confirm: false, onPick: onAgent }} agent={agent === "claude" ? agent : hero.agent ?? null} cwd={root.id}
            model={{ picked: model, busy: false, onPick: (m) => { setModel(m ?? undefined); rememberModel(root.id, m); } }}
            effort={{ picked: effort, now: undefined, busy: false, onPick: (level) => { setEffort(level ?? undefined); rememberEffort(root.id, level); } }}
            mode={{ changed: mode, running: null, picked: undefined, live: false, onPick: (m) => { setTaskOnly(false); setMode(m); }, task: { on: taskOnly, back: mode ?? undefined, onPick: () => setTaskOnly(true) } }} />}
        />
        </div>
        <TeamStarters starters={startersFor(hero, root.name)} onPick={put} />
      </div>
    </div>
  );
}
