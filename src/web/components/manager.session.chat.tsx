import type { ReactNode } from "react";
import { words } from "../../lang/lang.ts";
import { RUN_HINT } from "@/components/approval.parts.tsx";
import { Composer } from "@/components/manager.chat.composer.tsx";
import { MessageList } from "@/components/manager.chat.list.tsx";
import { AnsweredCards, PinnedCards } from "@/components/manager.session.cards.tsx";
import { crashMaxOf, systemRows } from "@/components/manager.session.model.tsx";
import type { SessionViewProps } from "@/components/manager.session.view.tsx";
import { ManagerTerminalView } from "@/components/manager.terminal.view.tsx";
import { ScrollPane } from "@/components/scroll.pane.tsx";
import { switchingPlaceholder } from "@/lib/handoff.ts";
import { approvalIdsInChat } from "@/lib/chat.system.ts";
import { planMessageId } from "@/lib/approval.summary.ts";
import { useStickToEnd } from "@/lib/stick.bottom.use.ts";

/** Chat column width (spec §13.2: at most 760 px). */
export const CHAT_COLUMN = "mx-auto w-full max-w-[760px] px-4";

export interface Fill { text: string; n: number }

const SAY = words({ readOnly: "Read-only dashboard. Continue this manager from the terminal:" }, { readOnly: "Dashboard hanya-baca. Lanjutkan manager ini dari terminal:" });

/** The conversation: chat with inline cards and the composer, or the terminal; pending cards pinned below either. */
export function SessionChat({ p, fill, onPrompt }: { p: SessionViewProps; fill: Fill | undefined; onPrompt: (text: string) => void }) {
  const { manager: m, view, actions: a } = p;
  const own = useStickToEnd(view.chat.messages.length);
  const scroll = p.scroll ?? own;
  const sending = p.pending.some((x) => !x.error && !(x.uuid && view.chat.messages.some((msg) => msg.id === x.uuid)));
  // An approval with its own card in the chat is answered there; the pinned and answered copies would only repeat it.
  const inChat = approvalIdsInChat(view.chat.messages.map((x) => x.text));
  const cards = { approvals: p.approvals.filter((x) => !inChat.has(x.id)), requests: p.requests, deviceNames: p.deviceNames, readOnly: p.readOnly, checking: p.checking };
  const after: ReactNode = <AnsweredCards {...cards} />;
  const restarts = systemRows(m, crashMaxOf(m), view.chat.messages.flatMap((x) => (x.system ? [x.system] : [])));
  const terminal = m.mode === "terminal";
  const hasPending = p.approvals.some((x) => x.status === "pending") || p.requests.some((x) => x.status === "pending");
  return (
    <>
      {terminal ? (
        <ManagerTerminalView managerId={m.id} readOnly={p.readOnly} deviceNames={p.deviceNames} />
      ) : (
        <ScrollPane scroll={scroll} className="overscroll-contain">
          <div className={`${CHAT_COLUMN} py-4`}>
            <MessageList view={view} earlier={p.earlier} onLoadEarlier={a.loadEarlier} pending={p.pending} onDismissPending={a.dismissPending} after={after} restarts={restarts} hasTranscript={m.transcriptPath !== null} readOnly={p.readOnly} onPrompt={onPrompt} sys={{ approvals: p.approvals, deviceNames: p.deviceNames, readOnly: p.readOnly, checking: p.checking }} />
          </div>
        </ScrollPane>
      )}
      {/* Terminal mode has no composer: the bar shows only for pending cards (relayed tool prompts can be answered here). */}
      {(!terminal || hasPending) && (
        <div className="border-t bg-background pb-[env(safe-area-inset-bottom)]">
          <div className={`${CHAT_COLUMN} flex flex-col gap-2 py-2`}>
            <PinnedCards {...cards} planId={planMessageId(view.chat.messages)} />
            {terminal ? null : p.readOnly ? (
              <p className="py-1 text-sm text-muted-foreground">{SAY().readOnly} <code className="font-mono">{RUN_HINT}</code></p>
            ) : (
              <Composer onSend={(...args) => { scroll.follow(); return a.send(...args); }} sending={sending} fill={fill} switching={switchingPlaceholder(p.busy, m.mode)} />
            )}
          </div>
        </div>
      )}
    </>
  );
}
