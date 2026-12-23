import type { ReactNode } from "react";
import { parsePeer } from "../../managers/peer.message.ts";
import type { UiMessage } from "../../managers/transcript.read.ts";
import { messageAnchor } from "@/components/approval.parts.tsx";
import { PeerLines } from "@/components/chat.peer.tsx";
import { SystemMessage, type SysCtx } from "@/components/chat.system.tsx";
import { ChatEmpty } from "@/components/manager.chat.empty.tsx";
import { MessageText, StreamCaret } from "@/components/manager.chat.text.tsx";
import { ToolRow } from "@/components/manager.chat.tool.tsx";
import { PictureContext } from "@/components/chat.picture.mark.tsx";
import { SentText } from "@/components/pointing.chip.tsx";
import type { Earlier, PendingSend } from "@/components/manager.session.actions.tsx";
import { isHostNote, olderThanLive, type ChatView, type Footer } from "@/components/manager.session.model.tsx";
import { Button } from "@/components/ui/button.tsx";
import { toolRuns } from "@/lib/chat.runs.ts";
import { isForManager } from "@/lib/chat.system.ts";
import { fmtUsd } from "@/lib/format.ts";
import { pictureTrail } from "@/lib/picture.trail.ts";

const UserBubble = ({ children }: { children: ReactNode }) => (
  <div className="ml-auto flex max-w-[85%] min-w-0 flex-col items-end gap-1">
    <div className="max-w-full rounded-lg bg-secondary px-3 py-2 text-secondary-foreground">{children}</div>
  </div>
);

/** An automatic action or a notice: one centered muted line. */
export const SystemRow = ({ text }: { text: string }) => (
  <p role="note" className="mx-auto max-w-full px-2 text-center text-xs break-words text-muted-foreground">{text}</p>
);

const FooterRow = ({ f }: { f: Footer }) => (
  <p className="text-xs text-muted-foreground tabular-nums">
    {fmtUsd(f.costUsd)} · {Math.round(f.durationMs / 1000)} s{f.isError ? " · ended with an error" : ""}
  </p>
);

/** One saved transcript message (older pages, and sessions outside the host). */
export function TranscriptItem({ m }: { m: UiMessage }) {
  if (m.role === "user" && isHostNote(m)) return <SystemMessage text={m.text} role="user" at={m.ts} />;
  if (m.role === "user" && !m.own && parsePeer(m.text)) return <PeerLines text={m.text} />;
  if (m.role === "user") return <UserBubble><SentText text={m.text || "(prompt text not stored)"}>{(t) => <MessageText text={t} />}</SentText></UserBubble>;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {m.text && <MessageText text={m.text} />}
      {m.tools.length > 0 && <p className="font-mono text-xs text-muted-foreground">{m.tools.join(" · ")}</p>}
    </div>
  );
}

interface Props {
  view: ChatView;
  earlier: Earlier;
  onLoadEarlier: () => void;
  pending: PendingSend[];
  onDismissPending: (key: string) => void;
  /** Record-derived rows (restarts) and answered cards, shown after the messages. */
  after?: ReactNode;
  /** The manager has a transcript file to page back through; without one "Load earlier" would have nothing to load. */
  hasTranscript: boolean;
  /** Fills the composer with an example prompt (the empty state). */
  onPrompt?: (text: string) => void;
  readOnly?: boolean;
  /** What system cards need: approvals, device names, read-only. */
  sys?: SysCtx;
}

/** Whether "Load earlier" shows: only with a transcript, and until its start was reached (`before` null). */
export const showLoadEarlier = (hasTranscript: boolean, before: Earlier["before"]): boolean => hasTranscript && before !== null;

/** The conversation: older transcript pages, live messages with tool rows and turn footers, the streaming text, and this tab's unsent messages. */
export function MessageList({ view, earlier, onLoadEarlier, pending, onDismissPending, after, hasTranscript, onPrompt, readOnly, sys }: Props) {
  const { chat, footers } = view;
  const footersAfter = (id: string | null) => footers.filter((f) => f.afterId === id).map((f, i) => <FooterRow key={`${id}:${i}`} f={f} />);
  const older = olderThanLive(earlier.items, chat).filter((m) => !isForManager(m));
  const pictures = pictureTrail([...older, ...chat.messages]);
  // A message a turn footer hangs on is never folded away, or the footer would vanish with it.
  const { extra, folded } = toolRuns(chat.messages, { lastOfReply: new Set(footers.flatMap((f) => (f.afterId ? [f.afterId] : []))) });
  const streaming = Object.entries(chat.streaming);
  const shownPending = pending.filter((p) => !(p.uuid && chat.messages.some((m) => m.id === p.uuid)));
  // With a transcript not read to its start, nothing here does not mean nothing was said.
  const empty = !showLoadEarlier(hasTranscript, earlier.before) && older.length === 0 && chat.messages.length === 0 && streaming.length === 0 && shownPending.length === 0 && chat.turn !== "running";
  return (
    <ol className="flex flex-col gap-4" aria-label="Conversation">
      {showLoadEarlier(hasTranscript, earlier.before) && (
        <li className="flex flex-col items-center gap-1">
          <Button size="sm" variant="ghost" className="max-sm:min-h-11" disabled={earlier.loading} onClick={onLoadEarlier}>{earlier.loading ? "Loading…" : "Load earlier"}</Button>
          {earlier.error && <p role="alert" className="text-xs text-tone-danger-fg">{earlier.error}</p>}
        </li>
      )}
      {empty && <li><ChatEmpty onPick={onPrompt} readOnly={readOnly} /></li>}
      {older.map((m) => <li key={`t:${m.id}`}><PictureContext.Provider value={pictures.at.get(m.id)!}><TranscriptItem m={m} /></PictureContext.Provider></li>)}
      {footersAfter(null).map((f, i) => <li key={`f0:${i}`}>{f}</li>)}
      {chat.messages.filter((m) => !folded.has(m.id) && !isForManager(m)).map((m) => (
        <li key={m.id} id={messageAnchor(m.id)} className="flex min-w-0 scroll-mt-4 flex-col gap-2">
          {m.role === "notice" || (m.role === "user" && isHostNote(m)) ? (
            <SystemMessage text={m.text} role={m.role} system={m.system} at={m.at} summary={m.summary} ctx={sys} />
          ) : m.role === "user" && !m.own && parsePeer(m.text) ? (
            <PeerLines text={m.text} workers={view.workerViews} />
          ) : m.role === "user" ? (
            <PictureContext.Provider value={pictures.at.get(m.id)!}><UserBubble><SentText text={m.text}>{(t) => <MessageText text={t} />}</SentText></UserBubble></PictureContext.Provider>
          ) : (
            <div className="flex min-w-0 flex-col gap-2">
              {m.text && <PictureContext.Provider value={pictures.at.get(m.id)!}><MessageText text={m.text} /></PictureContext.Provider>}
              {[...m.toolIds, ...(extra.get(m.id) ?? [])].map((tid) => chat.tools[tid] && <ToolRow key={tid} tool={chat.tools[tid]!} />)}
              {m.error && <p role="alert" className="text-xs text-tone-danger-fg">{m.error}</p>}
            </div>
          )}
          {footersAfter(m.id)}
        </li>
      ))}
      {streaming.map(([mid, s]) => (
        <li key={`s:${mid}`} aria-live="polite">
          {s.text ? <PictureContext.Provider value={pictures.last}><MessageText text={s.text} caret /></PictureContext.Provider> : <p className="text-sm text-muted-foreground">Thinking…<StreamCaret /></p>}
        </li>
      ))}
      {chat.turn === "running" && streaming.length === 0 && (
        <li><p className="text-sm text-muted-foreground">Working…<StreamCaret /></p></li>
      )}
      {chat.retry && <li><SystemRow text={`API error, retrying · attempt ${chat.retry.attempt}/${chat.retry.max}`} /></li>}
      {after && <li className="flex flex-col gap-2">{after}</li>}
      {shownPending.map((p) => (
        <li key={p.key}>
          <UserBubble><MessageText text={p.text} /></UserBubble>
          <p className="mt-1 text-right text-xs text-muted-foreground" role="status">
            {p.error ? <span className="text-tone-danger-fg">{p.unconfirmed ? "Not confirmed" : "Not sent"}: {p.error}<button type="button" className="ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" onClick={() => onDismissPending(p.key)}>Dismiss</button></span> : "sending…"}
          </p>
        </li>
      ))}
    </ol>
  );
}
