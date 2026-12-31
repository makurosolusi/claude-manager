import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { shiftMarks } from "../../attachments/picture.marks.ts";
import { words } from "../../lang/lang.ts";
import { showsHistory, useSessionActions } from "@/components/manager.session.actions.tsx";
import { useCatchUp } from "@/components/manager.session.catchup.tsx";
import { useHoldChat } from "@/components/manager.session.held.ts";
import { useManagerSession, type SessionData } from "@/components/manager.session.state.tsx";
import { useDraftText } from "@/components/request.similar.tsx";
import { useAnswerScroll } from "@/components/workspace.answer.scroll.tsx";
import { ChangesPill } from "@/components/workspace.changes.pill.tsx";
import { isEmptyChat, type Crew } from "@/components/workspace.chat.tsx";
import { useComposerFold } from "@/components/workspace.composer.fold.tsx";
import { composerText, focusComposer, type ComposerFill, type ComposerInsert } from "@/components/workspace.composer.tsx";
import { useHostState } from "@/components/workspace.host.bar.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useCheckedReports } from "@/lib/answer.evidence.ts";
import { useKeyEffect } from "@/lib/key.effect.use.ts";
import { lastStop } from "@/lib/answer.facts.ts";
import { useBoard } from "@/lib/board.client.ts";
import { stoppedByBudget } from "@/lib/budget.stop.ts";
import { CENTRAL_NAME, isCentralRow } from "@/lib/central.ts";
import { chatDraftKey, clearDraft } from "@/lib/chat.draft.ts";
import { useChatKeys } from "@/lib/chat.keys.ts";
import { useChatLocate } from "@/lib/chat.locate.ts";
import { takeReply } from "@/lib/chat.reply.ts";
import { useChatPlace } from "@/lib/chat.place.ts";
import { approvalIdsInChat } from "@/lib/chat.system.ts";
import { useWidgetShown } from "@/lib/dock.running.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { useNow } from "@/lib/now.ts";
import { usePhone } from "@/lib/phone.use.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { useShells } from "@/lib/shells.client.ts";
import { useSideQuestion } from "@/lib/side.question.ts";
import { oneAtATime, useSessionSmart } from "@/lib/smart.client.ts";
import type { Done } from "@/lib/workspace.commands.ts";
import { useRunsOut } from "@/lib/usage.speed.ts";
import { refreshInbox, useDeviceNames, useInbox } from "@/lib/use.managers.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import { liveShells, reconcileShells } from "@/lib/workspace.background.ts";
import type { ChangesState } from "@/lib/workspace.changes.ts";
import { setPermissionMode, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { takeDraft } from "@/lib/workspace.draft.ts";
import { useChatDock } from "@/lib/workspace.layout.ts";
import { useKnownPaths } from "@/lib/workspace.mention.known.ts";
import { mentionCandidates } from "@/lib/workspace.mention.ts";
import { useChatMeta } from "@/lib/workspace.meta.ts";
import { classifyProblem, usageNote } from "@/lib/workspace.model.ts";
import { speakerOf } from "@/lib/workspace.persona.ts";
import { useWorkspaceSend } from "@/lib/workspace.send.ts";
import { useSilentCheck } from "@/lib/workspace.silent.ts";
import { teamOf, useTeamData, workingNow } from "@/lib/workspace.team.ts";
import { activityOf, botNamesOf, callsOf, outcomeOf, repliesOf, spanOf, summaryOf, totalsOf, workersOf } from "@/lib/workspace.turn.ts";
import { useUnsent, type Unsent } from "@/lib/workspace.unsent.ts";
import { findWorker, useChatWorkers } from "@/lib/workspace.workers.ts";

// What the page of one live chat knows and remembers. The conversation (workspace.active.body.tsx) and everything over and with the message
// box (workspace.active.foot.tsx) are drawn from it.

const CRASH_REASONS = ["crash", "crash-loop", "crash-unsafe", "startup-failed"];
const SAY = words(
  { nextStart: "Applies at next start.", background: "Waiting on a background command", modeFailed: (why: string) => `Mode was not changed: ${why}.` },
  { nextStart: "Berlaku saat dimulai lagi.", background: "Menunggu perintah di latar belakang", modeFailed: (why) => `Mode tidak diubah: ${why}.` },
);

interface Input {
  id: string; root: WorkspaceRoot | undefined; changes: ChangesState; onOpenChanges: (entryId: string) => void; insert?: ComposerInsert;
  onOpenFile?: (path: string) => void; filesRev: string;
}

/** The mode he picked for this chat, until the host's own `mode` event says it. */
export function useModePick(id: string, current: string | null | undefined) {
  // Tagged with its chat: an answer that comes after he opened another one is never shown there.
  const [pick, setPick] = useState<ModePick>({ id, mode: null, error: null, note: null });
  const amend = (change: Partial<ModePick>) => setPick((p) => (p.id === id ? { ...p, ...change } : p));
  // The host's own `mode` event is the truth once it arrives.
  useKeyEffect(() => { amend({ mode: null }); }, [id, current]);
  const own = pick.id === id ? pick : { mode: null, error: null, note: null };
  /** `tell`: the buttons' way, where the reason or the next-start note is kept here; without it the caller says the outcome. */
  const set = (next: Parameters<typeof setPermissionMode>[1], { tell = false, task = false } = {}): Promise<Done> => {
    const done = oneAtATime(`mode:${id}`, async () => {
      setPick({ ...own, id, error: null });
      try {
        const later = (await setPermissionMode(id, next, task)).applied === "next-start" && !task;
        amend({ ...(task ? {} : { mode: next }), note: tell && later ? SAY().nextStart : null });
        return later ? { ok: true, say: SAY().nextStart } : { ok: true };
      } catch (e) {
        console.warn(`mode of chat ${id} not set: ${whyOf(e)}`);
        return { ok: false, why: SAY().modeFailed(whyOf(e).replace(/\.$/, "")) };
      }
    });
    if (tell) void done.then((r) => { if (!r.ok) amend({ error: r.why }); });
    return done;
  };
  const change = (next: Parameters<typeof setPermissionMode>[1], task = false) => void set(next, { tell: true, task });
  return { mode: own.mode, error: own.error, note: own.note, set, change, clearError: () => amend({ error: null }) };
}
type ModePick = { id: string; mode: string | null; error: string | null; note: string | null };

/** Everything read and kept for one chat: its session, its message box, its scroll, its dock and its team. */
export function useActiveData({ id, root, changes, onOpenChanges, insert, onOpenFile, filesRev }: Input) {
  const raw = useManagerSession(id);
  const { workers, files, sid } = useChatWorkers(id, raw, filesRev);
  const s = workers === raw.view.workerViews ? raw : { ...raw, view: { ...raw.view, workerViews: workers } };
  const act = useSessionActions(id);
  useHoldChat(id, raw.view, act.earlier.items);
  const smart = useSessionSmart(id);
  const meta = useChatMeta(id);
  const hidePaths = usePrivacy();
  const attach = useAttachments(root?.id);
  // Nothing runs that could take a message: it goes back into the box, and the bar over the box says why.
  const out = useWorkspaceSend(id, (key) => { refreshInbox(); const back = editPending(key); if (back) setUnsent(back); }, s.manager ?? undefined);
  const [unsent, setUnsent] = useUnsent(id);
  const side = useSideQuestion(id);
  /** A message that was not sent, or was taken back, goes into the box again, in front of anything typed since, with its pictures and their numbers. */
  function editPending(key: string): Unsent | null {
    const back = out.take(key);
    if (!back) return null;
    const before = attach.restore(back.images);
    const text = shiftMarks(takeReply(id, back.text, composerText()), back.images.length, before);
    setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true, gap: "\n" }));
    return { uuid: back.uuid, text };
  }
  const takeBack = (key: string, change: boolean) => void out.back(key).then((gone) => { if (gone && change) editPending(key); else focusComposer(); });
  const inbox = useInbox();
  const deviceNames = useDeviceNames();
  const readOnly = useWriteMode() === false;
  const host = useHostState();
  const runsOut = useRunsOut(s.view.chat.rateLimit, s.view.chat.turn === "running" || workingNow(s.view.workerViews).length > 0, useNow());
  // Only helpers the host runs: those of a session a terminal holds cannot be asked or stopped from here.
  const hosted = files.length ? null : raw.view.workerViews;
  useSilentCheck(id, hosted, s.setWorkers);
  const { scroll, standing, answer, newAt } = useAnswerScroll(id, s.view.chat, act.earlier.items);
  useChatKeys(scroll);
  const catching = useCatchUp(s, act, scroll);
  const draft = useDraftText();
  const phone = usePhone();
  // The request card is drawn (not hidden for this chat), so on a phone it can carry the team line.
  const [cardShown, setCardShown] = useState(false);
  // Plain Claude has no team; a manager or division chat reads its division and the bots' spend.
  const teamData = useTeamData(s.manager?.sessionId ?? s.manager?.id, !!s.manager && s.manager.agent !== "claude");
  const [fill, setFill] = useState<ComposerFill>();
  // A message handed over by Open on the "already running" confirm waits in the box, unsent.
  // It can also be handed to a chat that was kept hidden: it then goes in front of what he typed there.
  useEffect(() => { const d = takeDraft(id); if (d) { const before = attach.restore(d.images); setFill((f) => ({ text: shiftMarks(d.text, d.images.length, before), n: (f?.n ?? 0) + 1, prefix: true, gap: "\n" })); } }, [id]);
  const modePick = useModePick(id, meta.permissionMode);
  // The owner pressed Stop on the turn now ending: it ends as "Stopped", not as a green "Done". Cleared by the next send.
  const [stopped, setStopped] = useState(false);
  // The worker whose live panel is open (task id), from a card, tree row, strip chip or team row.
  const [openWorker, setOpenWorker] = useState<string | null>(null);
  // The background command whose drawer is open (task id), from a shell chip or a board row.
  const [pickedShell, setOpenShell] = useState<string | null>(null);
  // The dock sits beside the chat when the chat area is wide (remembered), else it is a drawer; `?board=1` opens the overlay Work board.
  // The board reads on mount, at every turn end and when a worker changes (the closing card and the dock's Work card need it).
  const dock = useChatDock();
  // A link to a card of the Overview: a helper's view would stand in its place.
  useEffect(() => { if (dock.focus?.link) setOpenWorker(null); }, [dock.focus]);
  // The docked Overview's Working now card already shows the team: the strip then speaks only for a stuck worker.
  // A helper's view or the Work board takes the Overview's place beside the chat (it comes back after), or lies over the conversation:
  // the message box stays in reach either way.
  const panelWorker = findWorker(openWorker, s.view.workerViews);
  const showWorker = (task: string | null) => { if (task && dock.drawerOpen) dock.close(); setOpenWorker(task); };
  const overviewShown = dock.docked && dock.open && !panelWorker && !dock.board;
  const runningShown = useWidgetShown("now", overviewShown);
  const board = useBoard(id, { turns: s.view.footers.length, workers: (s.view.workerViews ?? []).map((w) => `${w.taskId}:${w.status}`).join() });
  const ended = (s.view.workerViews ?? []).filter((w) => w.endedAt).length;
  const checked = useCheckedReports(id, ended > 0, `${s.view.footers.length}:${ended}`);
  // What the host knows of the running shells (progress, expected time); read only while a shell runs, the chat has had a helper
  // (only this list names a helper's command, which may outlive it), the board is open or a drawer is.
  const shellInfos = useShells(id, s.view.shells.length > 0 || !!s.view.workerViews?.length || dock.open || dock.board || pickedShell !== null);
  // A helper's row goes by its call id until the host learns the task id: an open drawer follows it there.
  const openShell = shellInfos.find((i) => i.toolUseId === pickedShell)?.taskId ?? pickedShell;
  const requests = inbox.requests.filter((r) => r.managerId === id);
  const history = showsHistory({ ready: s.load.state === "ready", hasTranscript: !!s.manager?.transcriptPath, messages: s.view.chat.messages.length, earlier: act.earlier });
  useEffect(() => { if (history) act.actions.loadEarlier(); }, [history]);
  // A chat that no longer exists keeps no draft.
  useEffect(() => { if (s.load.state === "not-found") clearDraft(chatDraftKey(id)); }, [s.load.state]);
  // Show in chat, and a link's `?locate=` once the first page of history is in.
  const shown = s.load.state === "ready" && !!s.manager && !history;
  // Without a link that names a message, a chat opens where he last read. Not while its first page loads; a later one is his own.
  const [placed, setPlaced] = useState(false);
  useEffect(() => { if (shown && !act.earlier.loading) setPlaced(true); }, [shown, act.earlier.loading]);
  useChatPlace(id, scroll, { ready: placed, answer: answer.mark, unread: answer.unread, loadEarlier: act.loadEarlier });
  // The message he thought unsent did arrive (the service died after it took it): nothing is left to send.
  const arrived = !!unsent && [...s.view.chat.messages, ...act.earlier.items].some((x) => x.id === unsent.uuid);
  useEffect(() => {
    if (!arrived) return;
    setUnsent(null);
    const box = composerText();
    // What he wrote behind those words stays, with the pictures; a box he changed otherwise is left as it is.
    if (!box.startsWith(unsent!.text)) return;
    const added = box.slice(unsent!.text.length).trimStart();
    if (!added) attach.clear();
    setFill((f) => ({ text: added, n: (f?.n ?? 0) + 1 }));
  }, [arrived]);
  /** The chat and the first page of its history are on the page. */
  const settled = shown && !act.earlier.loading;
  const locator = useChatLocate(act.loadEarlier, settled);

  const waiting = s.approvals.filter((a) => a.status === "pending").length + requests.filter((r) => r.status === "pending").length;
  const fold = useComposerFold(phone && waiting > 0, `${fill?.n ?? 0}:${insert?.n ?? 0}`);
  const before = useRef(waiting);
  // An answered card takes the focus with it: put it back where the owner types.
  // A card that left while he was away (or the link was down) did not leave under his hand: the focus stays where it is.
  useEffect(() => { if (!s.fresh) { before.current = 0; return; } if (before.current > 0 && waiting === 0) focusComposer(); before.current = waiting; }, [waiting, s.fresh]);

  // Bare @names (Makefile, @scope/pkg) become chips only once the project shows they exist.
  const said = [...s.view.chat.messages.filter((x) => x.role === "user").map((x) => x.text), ...act.earlier.items.filter((x) => x.role === "user").map((x) => x.text), ...out.pending.map((p) => p.text)];
  const known = useKnownPaths(root?.id, said.flatMap(mentionCandidates), changes.entries.flatMap((e) => e.files.map((f) => f.path)));

  // The same objects while they say the same: every row of the chat is drawn again when one of these changes (ChatThread keeps its rows).
  const paths = useMemo(() => ({ root: root?.id, onOpenFile }), [root?.id, onOpenFile]);
  const logFor = useCallback<NonNullable<Crew["logFor"]>>((w) => (files.includes(w) && sid ? { managerId: sid, terminal: true } : { managerId: id, terminal: false }), [files, sid, id]);
  const changesOf = useCallback((uuid: string) => <ChangesPill entry={changes.byTurn(uuid)} onOpen={onOpenChanges} undo={readOnly || !root ? undefined : { root: root.id, entries: changes.entries, onEntry: changes.upsert }} />, [changes.entries, onOpenChanges, readOnly, root?.id]);
  return {
    s, act, catching, smart, meta, hidePaths, attach, out, unsent, setUnsent, side, editPending, takeBack, deviceNames, readOnly, host, runsOut, hosted, scroll, standing, newAt, draft, phone, cardShown, setCardShown,
    teamData, fill, setFill, modePick, stopped, setStopped, panelWorker, setOpenWorker, showWorker, openShell, setOpenShell, dock, overviewShown, runningShown, board, checked, shellInfos, requests, settled, locator, waiting, fold,
    known, paths, logFor, changesOf,
  };
}
export type ActiveData = ReturnType<typeof useActiveData>;

/** What follows from it once the chat `m` is there: how it stands, who works, and what may be done. Nothing is fetched or remembered here. */
export function chatFacts(d: ActiveData, m: NonNullable<SessionData["manager"]>, changes: ChangesState, open: { onOpenChanges: (entryId: string) => void; onOpenFile?: (path: string) => void }) {
  const { s, act, out, readOnly, teamData, hidePaths, setFill } = d;
  const { chat } = s.view;
  const sending = out.pending.some((x) => !x.held && !x.error && x.back !== "done" && x.before === undefined && !(x.uuid && chat.messages.some((msg) => msg.id === x.uuid)));
  const empty = isEmptyChat(s.view, act.earlier, m.transcriptPath !== null, out.pending.length);
  const crashed = m.status === "exited" && !!m.exit && CRASH_REASONS.includes(m.exit.reason);
  // A short wait for the next read changes nothing on screen; a long one stops what is held from reading as running.
  const current = d.catching.checking !== "stale";
  const turnRuns = current && !crashed && !stoppedByBudget(m) && chat.turn === "running"; // a dead child answers nothing: no stuck Working/Stop
  const working = current && !crashed && (turnRuns || sending);
  const startup = crashed && m.exit?.reason === "startup-failed" ? classifyProblem(m.exit.problem) : null;
  const usage = d.runsOut ?? usageNote(chat.rateLimit);
  // A chat the spending limit stopped says so once, over the message box; its error line and health item would only repeat it.
  const budgetStop = stoppedByBudget(m) && !sending;
  // An approval with its own card in the chat is answered there; the pinned and answered copies would only repeat it.
  const inChat = approvalIdsInChat(chat.messages.map((x) => x.text));
  const cards = { approvals: s.approvals.filter((x) => !inChat.has(x.id)), requests: d.requests, deviceNames: d.deviceNames, readOnly, checking: d.catching.checking };
  const team = teamData.divisions && teamOf(m.agent, teamData.divisions.items);
  const pool = teamData.divisions?.pool ?? [];
  const central = isCentralRow(m); // Central: fixed name, its own starters, no agent switch
  const speaker = { ...speakerOf(team), ...(central ? { call: CENTRAL_NAME } : m.callName ? { call: m.callName } : {}), ...(m.animal ? { animal: m.animal } : {}) };
  // The live strip and the faces read the last reply: its hand-offs, their workers, and how the turn ended.
  const lastReply = repliesOf(chat.messages).at(-1);
  const lastCalls = lastReply ? callsOf(lastReply, chat) : [];
  const turnWorkers = workersOf(lastCalls, s.view.workerViews);
  const activity = activityOf(working, s.view.workerViews, turnWorkers, pool, s.view.workers);
  // A background command (a full test run) keeps the chat live too: the strip names it, so a spinner never spins without a reason.
  // The host knows which of them still run: a command it found finished is no spinner, and it shows as "ended".
  const { running: shells, ended: endedShells } = reconcileShells(liveShells(s.view.shells, Date.now()), d.shellInfos, Date.now());
  const live = current && (working || workingNow(s.view.workerViews).length > 0 || shells.length > 0);
  const idleShell = shells.length > 0 && !working && activity.bots.length === 0;
  const totals = lastReply ? totalsOf(s.view.footers, lastReply.ids) : {};
  const outcome = current ? outcomeOf(totals, d.stopped || lastStop(chat.messages, s.view.footers) !== null, !!lastReply && lastReply.ids.some((x) => chat.messages.find((msg) => msg.id === x)?.error)) : null;
  const summary = team && totals.ms !== undefined ? summaryOf(botNamesOf(lastCalls).length, spanOf(totals.ms, turnWorkers), totals.costUsd) : undefined;
  const ask = (text: string) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1, prefix: true }));
  const runMood = idleShell ? "waiting" as const : activity.mood;
  const runLabel = idleShell ? SAY().background : activity.label;
  const crew: Crew = {
    speaker, pool, roster: team?.roster.filter((n) => !pool.find((p) => p.name === n)?.disabled) ?? [], model: chat.servedModel ?? d.meta.model ?? m.model ?? undefined, mood: live ? runMood : outcome ?? undefined,
    entries: changes.entries, spend: teamData.spend, known: d.known, onOpenFile: open.onOpenFile, onOpenChanges: open.onOpenChanges, onAsk: team ? ask : undefined, hidePaths,
    workers: s.view.workerViews, groups: s.view.workers, onOpenWorker: d.showWorker, card: d.board.board?.card ?? null, checked: d.checked,
    logFor: d.logFor,
  };
  const strip = current && team ? { speaker, live, mood: runMood, label: runLabel, summary, outcome, onOpenWorker: d.showWorker, team: { workers: s.view.workerViews, pool, entries: changes.entries, lastUserId: lastReply?.user, hidePaths, onOpenChanges: open.onOpenChanges } } : undefined;
  return {
    sending, empty, crashed, turnRuns, working, startup, usage, budgetStop, cards, team, pool, central, speaker, activity, shells, endedShells, live, outcome, ask, runMood, runLabel, crew, strip,
    canSend: !readOnly && m.status !== "exited",
    /** On a phone the request card and the "2 working" line are one bar: the card. */
    joined: d.phone && live && !!strip,
  };
}
export type ChatFacts = ReturnType<typeof chatFacts>;
