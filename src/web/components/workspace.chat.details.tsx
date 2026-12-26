import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { ManagerRecord } from "../../host/host.types.ts";
import type { Approval } from "../../host/approvals.ts";
import { useSessionActions } from "@/components/manager.session.actions.tsx";
import { emptyView, mergeSnapshot, withWorkerViews, type ChatView } from "@/components/manager.session.model.tsx";
import { SwitchAnyway } from "@/components/manager.session.switch.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useHandoffMenu } from "@/components/handoff.menu.tsx";
import { ChatDetailsSections, Section } from "@/components/workspace.chat.details.sections.tsx";
import { SAY } from "@/components/workspace.chat.details.words.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { stateOf } from "@/lib/handoff.ts";
import { cancelSwitch, SWITCH_POLL_MS, useHeldSwitch } from "@/lib/handoff.use.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { parseHash, withParams } from "@/lib/hash.route.ts";
import { getManager, whyOf } from "@/lib/managers.client.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";
import { heldKey, peek } from "@/lib/api.store.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";
import { readLastChat, readLastRoot, rememberChat } from "@/lib/workspace.restore.ts";

interface Detail { manager: ManagerRecord; view: ChatView; approvals: Approval[] }

/**
 * The chat's record: read on open, after each change made here, and on a poll while a turn runs or a switch waits (status frames
 * only reach chats someone subscribed to). Not `useManagerSession`: that unsubscribes the chat's live feed when it unmounts,
 * which the chat on screen still needs.
 */
function useDetail(id: string) {
  const socket = useManagersSocket();
  // Held per chat, so reopening draws at once; not in view.tab.allow.ts, so a reload keeps none of the record.
  const name = heldName("card:chat.details", id);
  const { data: detail, hold } = useHeld<Detail>(name);
  const [readOf, setReadOf] = useState<string>();
  const [failure, setFailure] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const order = useRef({ asked: 0, shown: 0 });
  const read = useCallback(() => {
    const n = ++order.current.asked;
    const late = () => n < order.current.shown || (order.current.shown = n, false);
    return getManager(id).then(
      (d) => {
        if (late()) return;
        setFailure(null);
        setReadOf(id);
        hold({ manager: d.manager, approvals: d.approvals as Approval[], view: withWorkerViews(mergeSnapshot(emptyView(), d.events), d) });
      },
      (e: unknown) => {
        console.warn(`chat details ${id}: reading the chat failed: ${(e as Error).message}`);
        if (!late()) setFailure(whyOf(e));
      },
    );
  }, [id, hold]);
  useEffect(() => { void read(); }, [read, tick]);
  const waiting = useHeldSwitch(id)?.name === "waiting";
  const unsettled = waiting || (!!detail && stateOf(detail.manager).working);
  useEffect(() => (unsettled ? startVisiblePoll(read, SWITCH_POLL_MS) : undefined), [unsettled, read]);
  // The kept switch ended (done or refused): show what the chat is now.
  const waited = useRef(waiting);
  useEffect(() => {
    if (waited.current && !waiting) void read();
    waited.current = waiting;
  }, [waiting]);
  useEffect(() => socket.on("status", (f: { managerId?: string; manager: ManagerRecord }) => {
    const d = peek(heldKey(name))?.data as Detail | undefined;
    if (f.managerId === id && d) hold({ ...d, manager: f.manager });
  }), [socket, id, name, hold]);
  return { detail, fresh: readOf === id, failure, tick, read, reload: () => setTick((n) => n + 1) };
}

/** A chat taken off the list: stay on this page (a new chat of the same project) when it was the one on screen. */
export function leaveForgottenChat(id: string): void {
  const route = parseHash(location.hash);
  const root = route.params.get("root") ?? readLastRoot();
  if (root && readLastChat(root) === id) rememberChat(root, null);
  if (route.params.get("chat") === id) location.hash = withParams(route, { chat: undefined, board: undefined, locate: undefined });
}

/** The old page's Continue in web / Return to terminal, with its questions. */
function Where({ manager: m, act }: { manager: ManagerRecord; act: ReturnType<typeof useSessionActions> }) {
  const t = SAY();
  const handoff = useHandoffMenu(m, act.busy === "mode", act.actions.mode, m.id);
  return (
    <Section title={t.where}>
      <div role="menu" aria-label={t.where} className="flex flex-col">
        {handoff.entry("flex min-h-11 w-full rounded-md border px-3 py-2 text-left text-sm outline-hidden focus-ring hover:bg-surface-hover disabled:opacity-60", (_, run) => run())}
      </div>
      {handoff.dialogs}
    </Section>
  );
}

// A nested dialog's Escape, and the keys typed here, must not reach the list or drawer this was opened from.
const stop = (e: SyntheticEvent) => e.stopPropagation();

export interface ChatDetailsProps {
  id: string;
  onClose: () => void;
  /** The chat was taken off the list: lists read again. */
  onForgot?: () => void;
}

/** "Chat details": everything about one chat that the old manager page has. Drawn only while open, so nothing is read before. */
export function ChatDetails({ id, onClose, onForgot }: ChatDetailsProps) {
  const t = SAY();
  const { detail, fresh, failure, tick, read, reload } = useDetail(id);
  const act = useSessionActions(id, () => { cancelSwitch(id); leaveForgottenChat(id); onForgot?.(); onClose(); }, read);
  const readOnly = useWriteMode() === false;
  const was = useRef(act.busy);
  useEffect(() => {
    if (was.current && !act.busy) reload();
    was.current = act.busy;
  }, [act.busy]);
  return (
    <div className="contents" {...{ onCancel: stop }} onKeyDown={stop}>
      <SidePanel open title={t.title} description={detail?.manager.name} onClose={onClose}>
        {act.error && <p role="alert" className="border-b px-4 py-2 text-xs break-words text-tone-danger-fg">{act.error}</p>}
        {act.note && <p role="status" className="border-b px-4 py-2 text-xs break-words text-muted-foreground">{act.note}</p>}
        {act.switchBlock && !readOnly && <SwitchAnyway block={act.switchBlock} busy={act.busy === "mode"} onForce={(mode) => act.actions.mode(mode, true)} />}
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
          {failure && (
            <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-3 text-sm text-tone-danger-fg">
              <span className="min-w-0 flex-1 break-words">{t.failed(failure)}</span>
              <Button size="sm" variant="outline" onClick={reload} className="max-sm:min-h-11">{t.retry}</Button>
            </div>
          )}
          {detail ? (
            // Before this visit's read nothing can be changed, and an old "working" is not said.
            <fieldset disabled={!fresh} className="min-w-0">
              <ChatDetailsSections {...detail} readOnly={readOnly} tick={tick} onChanged={reload} act={act} where={<Where manager={fresh ? detail.manager : { ...detail.manager, status: "waiting", waitingOn: undefined }} act={act} />} />
            </fieldset>
          ) : !failure && <p role="status" className="px-4 py-3 text-sm text-muted-foreground">{t.loading}</p>}
          <a href={managerHash(id)} className="flex min-h-11 items-center px-4 text-xs text-muted-foreground underline underline-offset-4 outline-hidden focus-ring-inset">{t.old}</a>
        </div>
      </SidePanel>
    </div>
  );
}
