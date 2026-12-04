import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { BlockedRow, messageAnchor } from "@/components/approval.parts.tsx";
import { SystemRow } from "@/components/manager.chat.list.tsx";
import type { Earlier, PendingSend } from "@/components/manager.session.actions.tsx";
import { isHostNote, olderThanLive, type ChatView } from "@/components/manager.session.model.tsx";
import { DelegatedCards } from "@/components/workspace.delegation.tsx";
import { CopyReply, Prose, RetryReply, ThoughtRow, ToolSummary, UserBubble } from "@/components/workspace.message.tsx";
import { Button } from "@/components/ui/button.tsx";
import { BLOCKED_PREFIX, type ChatState } from "@/lib/managers.model.ts";
import { replySegments } from "@/lib/workspace.model.ts";
import { delegationOf } from "@/lib/workspace.team.ts";

/** Rows far off screen skip layout and paint; the size hint keeps the scrollbar steady. */
const ROW = "group/reply [content-visibility:auto] [contain-intrinsic-size:auto_120px]";

/** How long each reply was thought about, measured on the streaming text (the finished message no longer carries its thinking). */
export function useThoughts(streaming: ChatState["streaming"]): Record<string, { ms: number; text: string }> {
  const [done, setDone] = useState<Record<string, { ms: number; text: string }>>({});
  const started = useRef<Record<string, { at: number; text: string }>>({});
  useEffect(() => {
    const now = Date.now();
    const finish = (id: string) => {
      const s = started.current[id];
      if (!s) return;
      delete started.current[id];
      setDone((d) => ({ ...d, [id]: { ms: now - s.at, text: s.text } }));
    };
    for (const [id, s] of Object.entries(streaming)) {
      if (s.thinking && !started.current[id]) started.current[id] = { at: now, text: s.thinking };
      else if (s.thinking && started.current[id]) started.current[id]!.text = s.thinking;
      if (s.text) finish(id);
    }
    for (const id of Object.keys(started.current)) if (!(id in streaming)) finish(id);
  }, [streaming]);
  return done;
}

interface Props {
  view: ChatView;
  earlier: Earlier;
  onLoadEarlier: () => void;
  hasTranscript: boolean;
  pending: PendingSend[];
  onDismissPending: (key: string) => void;
  /** Answered approval cards and restart rows, after the messages. */
  after?: ReactNode;
  /** A turn is in flight (the page decides: a chat whose child died is not running, whatever its last event said). */
  running: boolean;
  /** Shown under the last Claude message of each reply; `userUuid` is the owner message that started it. */
  footer?: (userUuid: string) => ReactNode;
  /** Sends a question again; offered under the last reply while nothing runs. */
  onRetry?: (text: string) => void;
}

/** For each reply's last Claude message, the id of the owner message that started it. */
function replyOwners(messages: ChatState["messages"]): Map<string, string> {
  const owners = new Map<string, string>();
  let user: string | undefined;
  messages.forEach((m, i) => {
    if (m.role === "user" && !isHostNote(m.text)) user = m.id;
    else if (m.role === "assistant" && user && (messages[i + 1] === undefined || messages[i + 1]!.role === "user")) owners.set(m.id, user);
  });
  return owners;
}

/** The conversation, claude.ai style: owner bubbles on the right, Claude's replies full width with Copy, thoughts and tool calls collapsed, hand-offs to bots as cards. */
export function ChatThread({ view, earlier, onLoadEarlier, hasTranscript, pending, onDismissPending, after, running, footer, onRetry }: Props) {
  const { chat } = view;
  const thoughts = useThoughts(chat.streaming);
  const older = olderThanLive(earlier.items, chat);
  const streaming = Object.entries(chat.streaming);
  const owners = replyOwners(chat.messages);
  const last = chat.messages.at(-1);
  const retryText = onRetry && !running && streaming.length === 0 && last?.role === "assistant" ? chat.messages.find((x) => x.id === owners.get(last.id))?.text : undefined;
  /** All of a reply's text, from the owner's message to its last Claude message. */
  const replyText = (lastId: string) => {
    const end = chat.messages.findIndex((x) => x.id === lastId);
    const start = chat.messages.findIndex((x) => x.id === owners.get(lastId));
    return chat.messages.slice(start + 1, end + 1).filter((x) => x.role === "assistant" && x.text).map((x) => x.text).join("\n\n");
  };
  const toolsOf = (ids: string[]) => ids.flatMap((t) => (chat.tools[t] ? [chat.tools[t]!] : []));
  const shownPending = pending.filter((p) => !(p.uuid && chat.messages.some((m) => m.id === p.uuid)));
  return (
    <ol className="flex flex-col gap-6" aria-label="Conversation">
      {hasTranscript && earlier.before !== null && (
        <li className="flex flex-col items-center gap-1">
          <Button size="sm" variant="ghost" className="max-sm:min-h-11" disabled={earlier.loading} onClick={onLoadEarlier}>{earlier.loading ? "Loading…" : "Load earlier"}</Button>
          {earlier.error && <p role="alert" className="text-xs text-tone-danger-fg">{earlier.error}</p>}
        </li>
      )}
      {older.map((m) => (
        <li key={`t:${m.id}`} className={ROW}>
          {m.role === "user" ? <UserBubble>{m.text || "(prompt text not stored)"}</UserBubble> : <div className="flex flex-col gap-2">{m.text && <Prose text={m.text} />}{m.tools.length > 0 && <p className="text-sm text-muted-foreground">Used {m.tools.length} {m.tools.length === 1 ? "tool" : "tools"}</p>}</div>}
        </li>
      ))}
      {chat.messages.map((m) => (
        <li key={m.id} id={messageAnchor(m.id)} className={`${ROW} flex min-w-0 scroll-mt-4 flex-col gap-1.5`}>
          {m.role === "notice" && m.text.startsWith(BLOCKED_PREFIX) ? (
            <BlockedRow tool={m.text.slice(BLOCKED_PREFIX.length)} />
          ) : m.role === "notice" || (m.role === "user" && isHostNote(m.text)) ? (
            <SystemRow text={m.text} />
          ) : m.role === "user" ? (
            <UserBubble>{m.text}</UserBubble>
          ) : (
            <>
              {thoughts[m.id] && <ThoughtRow {...thoughts[m.id]!} />}
              {replySegments(m).map((seg, i) => (seg.kind === "text" ? <Prose key={i} text={seg.text} /> : (
                <Fragment key={i}>
                  <ToolSummary tools={toolsOf(seg.ids).filter((t) => !delegationOf(t))} />
                  <DelegatedCards calls={toolsOf(seg.ids).filter((t) => delegationOf(t))} workers={view.workerViews} groups={view.workers} />
                </Fragment>
              )))}
              {m.error && <p role="alert" className="text-sm text-tone-danger-fg">{m.error}</p>}
              {/* Copy and Retry sit once under a whole reply, not under each of its messages (an empty row there is a gap). */}
              {owners.has(m.id) && (replyText(m.id) || (m === last && retryText)) && (
                <div className="-ml-2 flex items-center">
                  {replyText(m.id) && <CopyReply text={replyText(m.id)} />}
                  {m === last && retryText && <RetryReply onRetry={() => onRetry!(retryText)} />}
                </div>
              )}
              {footer && owners.has(m.id) && footer(owners.get(m.id)!)}
            </>
          )}
        </li>
      ))}
      {streaming.map(([mid, s]) => (
        <li key={`s:${mid}`} className="flex flex-col gap-1.5">
          {s.text ? <Prose text={s.text} caret /> : <p className="text-sm text-muted-foreground">{s.thinking ? "Thinking…" : "Working…"}</p>}
        </li>
      ))}
      {running && streaming.length === 0 && <li><p className="text-sm text-muted-foreground">Working…</p></li>}
      {chat.retry && <li><SystemRow text={`Something went wrong on Claude's side. Trying again (${chat.retry.attempt} of ${chat.retry.max}).`} /></li>}
      {after && <li className="flex flex-col gap-2">{after}</li>}
      {shownPending.map((p) => (
        <li key={p.key}>
          <UserBubble>{p.text}</UserBubble>
          <p className="mt-1 text-right text-xs text-muted-foreground" role="status">
            {p.error ? <span className="text-tone-danger-fg">Not sent: {p.error} <button type="button" className="underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring" onClick={() => onDismissPending(p.key)}>Dismiss</button></span> : "Sending…"}
          </p>
        </li>
      ))}
    </ol>
  );
}

/** True when nothing was said yet and nothing is on its way (the empty-state greeting shows). */
export function isEmptyChat(view: ChatView, earlier: Earlier, hasTranscript: boolean, pendingCount: number): boolean {
  const { chat } = view;
  return !(hasTranscript && earlier.before !== null) && olderThanLive(earlier.items, chat).length === 0 && chat.messages.length === 0
    && Object.keys(chat.streaming).length === 0 && pendingCount === 0 && chat.turn !== "running";
}
