import { useEffect, useRef, type ReactNode } from "react";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { Composer } from "@/components/manager.chat.composer.tsx";
import { MessageList, SystemRow } from "@/components/manager.chat.list.tsx";
import { AnsweredCards, PinnedCards } from "@/components/manager.session.cards.tsx";
import { crashMaxOf, systemRows } from "@/components/manager.session.model.tsx";
import type { SessionViewProps } from "@/components/manager.session.view.tsx";
import { ManagerTerminalView } from "@/components/manager.terminal.view.tsx";
import { planMessageId } from "@/lib/approval.summary.ts";

/** Chat column width (spec §13.2: at most 760 px). */
export const CHAT_COLUMN = "mx-auto w-full max-w-[760px] px-4";
/** Distance from the bottom, in px, within which new content keeps the chat scrolled to the end. */
const STICK_PX = 80;

/** Keeps a scroll box pinned to its end while the reader is at the end; leaves it alone once they scroll up. */
export function useStickToEnd() {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // Every render: new events, cards and pending sends all re-render; a no-op while the reader is scrolled up.
  useEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  const onScroll = () => {
    const el = ref.current;
    // A box behind another tab has no height and says nothing about the reader.
    if (el && el.clientHeight > 0) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
  };
  return { ref, onScroll };
}

export interface Fill { text: string; n: number }

/** The conversation: chat with inline cards and the composer, or the terminal; pending cards pinned below either. */
export function SessionChat({ p, fill, onPrompt }: { p: SessionViewProps; fill: Fill | undefined; onPrompt: (text: string) => void }) {
  const { manager: m, view, actions: a } = p;
  const scroll = useStickToEnd();
  const sending = p.pending.some((x) => !x.error && !(x.uuid && view.chat.messages.some((msg) => msg.id === x.uuid)));
  const cards = { approvals: p.approvals, requests: p.requests, deviceNames: p.deviceNames, readOnly: p.readOnly };
  const after: ReactNode = (
    <>
      {systemRows(m, crashMaxOf(m), view.chat.messages.flatMap((x) => (x.system ? [x.system] : []))).map((r) => <SystemRow key={r.key} text={r.text} />)}
      <AnsweredCards {...cards} />
    </>
  );
  const terminal = m.mode === "terminal";
  const hasPending = p.approvals.some((x) => x.status === "pending") || p.requests.some((x) => x.status === "pending");
  return (
    <>
      {terminal ? (
        <ManagerTerminalView managerId={m.id} readOnly={p.readOnly} deviceNames={p.deviceNames} />
      ) : (
        <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
          <div className={`${CHAT_COLUMN} py-4`}>
            <MessageList view={view} earlier={p.earlier} onLoadEarlier={a.loadEarlier} pending={p.pending} onDismissPending={a.dismissPending} after={after} hasTranscript={m.transcriptPath !== null} readOnly={p.readOnly} onPrompt={onPrompt} />
          </div>
        </div>
      )}
      {/* Terminal mode has no composer: the bar shows only for pending cards (relayed tool prompts can be answered here). */}
      {(!terminal || hasPending) && (
        <div className="border-t bg-background pb-[env(safe-area-inset-bottom)]">
          <div className={`${CHAT_COLUMN} flex flex-col gap-2 py-2`}>
            <PinnedCards {...cards} planId={planMessageId(view.chat.messages)} />
            {terminal ? null : p.readOnly ? (
              <p className="py-1 text-sm text-muted-foreground">Read-only dashboard. Continue this manager from the terminal: <code className="font-mono">{RUN_HINT}</code></p>
            ) : (
              <Composer onSend={a.send} sending={sending} fill={fill} />
            )}
          </div>
        </div>
      )}
    </>
  );
}
