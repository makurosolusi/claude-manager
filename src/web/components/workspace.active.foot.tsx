import { useEffect, useRef } from "react";
import { ApprovalReadOnlyHint } from "@/components/approval.parts.tsx";
import { PinnedCards } from "@/components/manager.session.cards.tsx";
import type { SessionData } from "@/components/manager.session.state.tsx";
import { PastWork } from "@/components/request.similar.tsx";
import { SubtitleBar } from "@/components/subtitle.bar.tsx";
import type { ActiveData, ChatFacts } from "@/components/workspace.active.data.tsx";
import { ActiveStrips } from "@/components/workspace.active.strips.tsx";
import { ActivityStrip } from "@/components/workspace.activity.tsx";
import { BudgetStrip } from "@/components/workspace.budget.strip.tsx";
import { ChatOptions } from "@/components/workspace.chips.tsx";
import { ComposerFold } from "@/components/workspace.composer.fold.tsx";
import { COMPOSER_ID, composerText, focusComposer, WorkspaceComposer,type ComposerInsert } from "@/components/workspace.composer.tsx";
import { HostDownBar } from "@/components/workspace.host.bar.tsx";
import { NextStepLine } from "@/components/workspace.next.step.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { SignInCard, signInReason, type SignInGate } from "@/components/workspace.signin.tsx";
import { SilentLine } from "@/components/workspace.silent.tsx";
import { ReplyStrip } from "@/components/workspace.reply.to.tsx";
import { sendWithReply } from "@/lib/chat.reply.ts";
import { planMessageId } from "@/lib/approval.summary.ts";
import { stopQuickRow } from "@/lib/quick.client.ts";
import { wentOnLine } from "@/lib/budget.stop.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { modelFailed } from "@/lib/smart.client.ts";
import { liveHandlers } from "@/lib/workspace.commands.run.ts";
import { CENTRAL_NAME, centralAgentHint, replyPlaceholder } from "@/lib/central.ts";
import { chatDraftKey } from "@/lib/chat.draft.ts";
import { createMover, flyFrom, setOrigin, shownRect, takeOrigin } from "@/lib/move.ts";
import { useNeedArrival } from "@/lib/needs.point.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { CHAT_COLUMN, PHONE_GIVES } from "@/lib/workspace.layout.ts";
import { useShortWindow } from "@/lib/short.window.ts";
import { rememberEffort, useEffortPick } from "@/lib/workspace.effort.ts";
import { agentKeyOf, rememberAgent, rememberModel, type AgentKey } from "@/lib/workspace.model.ts";
import { speakerName } from "@/lib/workspace.persona.ts";
import { modeBackLine } from "@/lib/workspace.task.mode.ts";
import { uuidFor } from "@/lib/workspace.unsent.ts";
import { useStandStill } from "@/components/workspace.active.stand.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { readOnly: "This dashboard is read-only, so messages cannot be sent here.", stopped: "This chat is stopped. Resume it to continue." },
  { readOnly: "Dashboard ini hanya bisa dibaca, jadi pesan tidak bisa dikirim dari sini.", stopped: "Chat ini berhenti. Lanjutkan dulu untuk meneruskan." },
);

/** The side answer's code comes with the first side question. */
const SideQuestion = lazyPage("SideQuestion", () => import("@/components/workspace.side.question.tsx").then((m) => m.SideQuestion), { quiet: true });

type Failed = { error: string | null; clearError: () => void };
/** The one error strip for the three picks of the message box. Its dismiss button clears the error it shows, and the next one shows; none while `covered`: the strip then shows another error. */
export function pickErrors(mode: Failed, effort: Failed, model: { modelError: string | null; clearModelError: () => void }, covered = false) {
  const failed: Failed[] = [mode, effort, { error: model.modelError === null ? null : modelFailed(model.modelError), clearError: model.clearModelError }];
  const shown = failed.find((f) => f.error !== null);
  return { modeError: shown?.error ?? null, onDismissModeError: () => { if (!covered) shown?.clearError(); } };
}

/** What stands over the box. On wide screens it is no box of its own; on a phone it is, unless nothing in it is in sight (no gap for it). */
const NOTES = `contents *:shrink-0 max-sm:-mx-1 max-sm:flex max-sm:flex-col max-sm:gap-2 max-sm:px-1 max-sm:[&:not(:has(>:not(.sr-only)))]:contents ${PHONE_GIVES}`;

/** Hands the height that is left through ComposerFold's two boxes to the message box. A folded box (`inert`) keeps its own height. */
const FOLD_ROOM = "flex min-h-0 shrink-1! flex-col [&>div]:flex [&>div]:min-h-0 [&>div]:flex-col [&>div>button]:shrink-0 [&>div>div:not([inert])]:flex [&>div>div:not([inert])]:min-h-0 [&>div>div:not([inert])]:flex-col";

interface Props {
  id: string;
  root: WorkspaceRoot | undefined;
  divisions: { id: string; name: string }[];
  manager: NonNullable<SessionData["manager"]>;
  data: ActiveData;
  facts: ChatFacts;
  insert?: ComposerInsert;
  onBrowse?: () => void;
  signInGate?: SignInGate;
  /** Closes the drawer, unfolds the box and puts him in it. */
  onWrite: () => void;
}

/** The message about to be sent leaves from the message box: its new bubble in the chat flies from there. */
export function sentHero(chat: () => HTMLElement | null): void {
  const box = shownRect(document.getElementById(COMPOSER_ID));
  if (!box) return;
  setOrigin("sent", box);
  const bubbles = () => [...(chat()?.querySelectorAll<HTMLElement>('[data-hero="sent"]') ?? [])];
  const before = new Set(bubbles());
  // The next frame: the bubble is drawn by then, and the list's own fade has started, so the flight wins over its rise.
  requestAnimationFrame(() => {
    const sent = bubbles().find((b) => !before.has(b));
    if (sent) flyFrom(sent, takeOrigin("sent"));
  });
}

/** The strips above the message box glide when one of them comes, goes or changes size. */
function useStackGlide() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stack = ref.current;
    if (!stack) return;
    const mover = createMover();
    const settle = () => mover.settle(stack.children as HTMLCollectionOf<HTMLElement>, { quiet: false });
    const sizes = new ResizeObserver(settle);
    const watch = () => { for (const child of stack.children) sizes.observe(child); };
    const list = new MutationObserver(() => { watch(); settle(); });
    list.observe(stack, { childList: true });
    watch();
    return () => { list.disconnect(); sizes.disconnect(); mover.stop(); };
  }, []);
  return ref;
}

/** Everything over and with the message box: what stands in the way, what waits for his answer, what the team does, and the box with its options. */
export function ActiveFoot({ id, root, divisions, manager: m, data: d, facts: f, insert, onBrowse, signInGate, onWrite }: Props) {
  useNeedArrival(id, onWrite);
  const { s, act, out, smart, meta, attach, side, draft, host, hosted, hidePaths, readOnly, scroll, unsent, waiting, modePick, setStopped } = d;
  const { startup, budgetStop, strip, crashed, live, pool, central } = f;
  const { chat } = s.view;
  const { box, ...still } = useStandStill(m, d, f);
  const stack = useStackGlide();
  const effort = useEffortPick(m);
  const commands = liveHandlers({
    id, rootId: root?.id, readOnly, central, paused: m.pid === null,
    setModel: smart.setModel, setEffort: effort.set, setPlan: () => modePick.set("plan"),
    openOverview: () => { d.setOpenWorker(null); d.dock.setBoard(false); if (!d.dock.open) d.dock.toggle(); },
  });
  // A send may go or fail after he went to another chat, whose box must not be read for this one.
  const shown = useRef(true);
  const leaving = () => { if (shown.current) { sentHero(() => scroll.ref.current); scroll.follow(); } };
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const typed = () => (shown.current ? composerText() : null);
  // Sent while the manager works, a message is named by a ref line, so its answer can say which one it is for. A command goes as it is.
  const named = (text: string) => f.working && !text.trimStart().startsWith("/");
  // On the box itself; above its one line while the box is folded away, so a waiting reply never goes out of sight.
  const reply = <ReplyStrip chat={id} name={speakerName(f.speaker)} topics={d.board.board?.topics} />;
  // On a short window the next step shares the ideas' row; a folded box has no such row.
  const beside = useShortWindow() && !d.fold.folded;
  const nextStep = <NextStepLine chat={id} draft={draft} board={d.board.board} live={live} overview={d.overviewShown} quiet={!f.canSend || f.empty || crashed || budgetStop || waiting > 0 || host !== "up" || !!side.aside || attach.items.length > 0} hidePaths={hidePaths} onWrite={(text) => { f.ask(text); focusComposer(); }} />;
  return (
    <div className="flex min-h-0 flex-col pb-[env(safe-area-inset-bottom)]">
      {/* On a window too low for all of it only the box's own wrapper shrinks, down to the Ideas list; the rest stays whole (on a phone the notes over it go first). */}
      <div data-composer-stack="" className={`${CHAT_COLUMN} flex min-h-0 flex-col gap-2 pt-2 pb-6 *:shrink-0 max-sm:pb-2`}>
        <div ref={stack} data-composer-notes="" className={NOTES}>
          <HostDownBar host={host} canStart={!readOnly} onStarted={s.reload} />
          <SignInCard gate={signInGate} />
          {still.stand?.kind === "budget" && <BudgetStrip manager={m} smart={smart} readOnly={readOnly} busy={act.busy === "recover"} onGoOn={() => act.actions.recover("resume", true)} />}
          <SilentLine managerId={id} workers={hosted} pool={pool} hidePaths={hidePaths} readOnly={readOnly} onAsk={(t) => { scroll.follow(); void out.send(t, undefined, false, true); }} onWorkers={s.setWorkers} />
          <ActiveStrips
            {...still} chat={id} readOnly={readOnly} act={act}
            modeNote={modeBackLine(m.modeBack, chat.messages) ?? modePick.note ?? effort.note} wentOn={wentOnLine(m.wentOnAt)} usage={f.usage}
            {...pickErrors(modePick, effort, smart, act.error !== null)}
          />
          <PinnedCards {...f.cards} planId={planMessageId(chat.messages)} cwd={m.cwd} />
          {strip && !(f.joined && d.cardShown) && <ActivityStrip {...strip} team={{ ...strip.team, ...(d.runningShown ? { compact: "alert", workers: hosted ? hosted.filter((w) => !w.stalled) : strip.team.workers } : { compact: "slim" }) }} />}
          {readOnly && <ApprovalReadOnlyHint />}
          <SubtitleBar box={scroll.ref} managerId={id} />
          {!beside && nextStep}
          <PastWork draft={draft} project={root?.id} />
          {side.aside && <SideQuestion aside={side.aside} chat={id} onWrite={onWrite} onClose={() => { side.close(); focusComposer(); }} onRetry={side.again} />}
        </div>
        {/* Outside the scrolling notes: the list it opens would be cut off there. */}
        {d.fold.folded && reply}
        <div className={FOLD_ROOM}><ComposerFold fold={d.fold}><WorkspaceComposer
          above={!d.fold.folded && reply}
          beside={beside && nextStep}
          onDraft={draft.type}
          outside={box}
          managerId={id}
          name={central ? CENTRAL_NAME : speakerName(f.speaker)}
          draftKey={chatDraftKey(id)}
          allowQuestion
          onSend={(t, images, question, dictated, landed) => { setStopped(false); leaving();return sendWithReply(id, t, (sent) => out.send(sent, images, false, question, dictated, landed, uuidFor(unsent, t), named(t)), typed, () => out.hold(t, images.length)); }}
          onAside={readOnly || side.running ? undefined : side.ask}
          onSendNow={(t, images, question, dictated, landed) => { setStopped(false); leaving();return sendWithReply(id, t, (sent) => out.send(sent, images, s.fresh, question, dictated, landed, undefined, named(t)), typed, () => out.hold(t, images.length)); }}
          working={f.working}
          waiting={waiting > 0}
          // A turn held from before the last read may be over: Stop (and Escape) do nothing until the chat is read.
          onStop={() => { stopQuickRow(id); if (!s.fresh) return; setStopped(true); act.actions.interrupt(); }}
          onNewChat={() => { location.hash = workspaceHref(root?.id); }}
          meta={meta}
          attach={attach}
          fill={d.fill}
          insert={insert}
          commands={commands}
          placeholder={replyPlaceholder(central, speakerName(f.speaker))}
          onBrowse={onBrowse}
          blockedReason={readOnly ? SAY().readOnly : signInReason(signInGate, m.pid !== null && m.lastError?.class !== "auth") ?? (m.status === "exited" && !startup ? SAY().stopped : undefined)}
          options={<ChatOptions agent={m.agent} cwd={m.cwd}
            role={central ? { fixed: CENTRAL_NAME, reason: centralAgentHint() } : { value: agentKeyOf(m, divisions), cwd: m.cwd, confirm: true, onPick: (k: AgentKey) => { if (root) rememberAgent(root.id, k); location.hash = workspaceHref(root?.id, undefined, { agent: k }); } }}
            model={{ picked: m.model, running: chat.servedModel ?? meta.model ?? undefined, busy: smart.modelBusy, onPick: (pick) => void smart.setModel(pick, true).then((r) => { if (r.ok && root) rememberModel(root.id, pick); }) }}
            effort={{ picked: effort.picked, now: effort.now, busy: effort.busy, onPick: (level) => void effort.set(level, true).then((r) => { if (r.ok && root) rememberEffort(root.id, level); }) }}
            mode={{ changed: modePick.mode, running: meta.permissionMode, picked: m.permissionMode, live: m.pid !== null, onPick: modePick.change, task: { on: !!m.modeTask, back: m.modeTask?.back, onPick: () => modePick.change("bypassPermissions", true) } }} />}
        /></ComposerFold></div>
      </div>
    </div>
  );
}
