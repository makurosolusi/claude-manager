import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, CheckCheck, Clock, MoreVertical } from "lucide-react";
import { ChatBubble } from "@/components/chat.bubble.tsx";
import { ChatLog } from "@/components/chat.log.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ThreadComposer } from "@/components/inbox.composer.tsx";
import { InboxRequest } from "@/components/inbox.request.tsx";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { DirectSwitch } from "@/components/messages.direct.tsx";
import { MuteControl } from "@/components/messages.mute.tsx";
import { PeerFileBlock, postWithFile, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import {
  decide, failedLine, findManager, goesByItself, laterLine, MESSAGE_ONLY, MESSAGE_ONLY_HINT, offLine, oneAtATime, PAUSED_LINE, PHONE_DECIDE_HINT, readingLine, readLine, shown, THREAD_PAGE, tickText, waitsLine,
  type DeliveryView, type ThreadManager, type WaitingItem,
} from "@/lib/inbox.thread.view.ts";
import { actOn, fetchReview, managerChoices, type ReviewAction, type ReviewItem } from "@/lib/messages.client.ts";
import {
  fetchPeers, fetchThreads, muteTarget, openThread, PEERS_PATH, presenceText, setBlocked, setPerms,
  type PeerMessage, type PeersOverview, type PeerThread, type PeerThreadView,
} from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

export const INBOX_THREAD_POLL_MS = 2_000;
/** Names, presence and manager status change slowly; they are read less often than the messages. */
const META_POLL_MS = 10_000;

export type ThreadMessageView = PeerMessage & { delivery?: DeliveryView | null; file?: PeerFileView | null; /** Null when the words are not on this device. */ missing?: boolean };
export type ThreadData = Omit<PeerThreadView, "messages"> & { more?: boolean; messages: ThreadMessageView[]; /** No thread here: only waiting messages. */ orphan?: string; /** This conversation's waiting messages, with why each waits. */ waits?: WaitingItem[] };
export interface ThreadMeta { overview: PeersOverview; thread: PeerThread | null }

/** Messages that wait without a thread on this device, shaped as a conversation so they can still be decided. */
export function orphanThread(id: string, items: readonly ReviewItem[]): ThreadData | null {
  const mine = items.filter((i) => i.threadId === id);
  if (!mine.length) return null;
  return {
    orphan: mine[0]!.target,
    thread: { id, title: "", paused: false, members: [] },
    messages: mine.map((i) => {
      const name = i.name ?? "Unknown device";
      return {
        id: i.id, at: i.at, mine: false, text: i.text ?? "", missing: i.text == null, read: false, label: name, file: i.file ?? null,
        who: { name, animal: null, device: name, project: null },
        review: { id: i.id, state: i.state, ask: i.ask ?? null, expiresAt: i.expiresAt },
      };
    }),
  };
}

async function fetchThreadData(id: string, limit: number): Promise<ThreadData> {
  try {
    return await apiJson<ThreadData>("GET", `${PEERS_PATH}/threads/${encodeURIComponent(id)}?limit=${limit}`);
  } catch (err) {
    if (!(err instanceof FilesError && err.status === 404)) throw err;
    const found = orphanThread(id, (await fetchReview("waiting")).items);
    if (!found) throw err;
    return found;
  }
}

/** Who is on each side of a conversation, worked out from the thread, the contacts and the thread list. */
export function threadParts(data: ThreadData, meta: ThreadMeta) {
  const { overview } = meta;
  const deviceOf = (h: string) => h.slice(0, h.indexOf("/"));
  const members = data.thread.members.map((m) => m.handle);
  const here = [...members.filter((h) => deviceOf(h) === overview.me.deviceId), ...(data.orphan ? [data.orphan] : [])];
  const manager = here.map((h) => findManager(overview, h)).find((m) => m !== null) ?? null;
  const theirs = members.find((h) => deviceOf(h) !== overview.me.deviceId) ?? null;
  const contact = theirs ? overview.contacts.find((c) => c.deviceId === deviceOf(theirs)) ?? null : null;
  const friend = data.orphan !== undefined || (meta.thread?.kind ?? (contact?.trust === "mine" ? "mine" : theirs ? "friend" : "local")) === "friend";
  const people = meta.thread?.people?.length ? meta.thread.people : [data.messages.find((m) => !m.mine)?.who].filter((w) => w !== undefined);
  const person = people[0] ?? null;
  const name = shown(people.map((p) => p.name).join(" + ") || data.thread.title || "Conversation");
  const device = person ? shown(person.device) : null;
  const place = !theirs || !device ? null : contact?.trust === "mine" || /computer/i.test(device) ? device : `${device}'s computer`;
  const title = !place ? name : person!.name === person!.device ? place : `${name} · ${place}`;
  return { manager, theirs, contact, friend, name, title, animal: person?.animal ?? null };
}

const TICK_ICON = { queued: Clock, sent: Check, delivered: CheckCheck, read: CheckCheck } as const;

/** How far one of the owner's messages got: an icon with its words for screen readers, plus the words when they matter. */
function Tick({ delivery, at, now }: { delivery: DeliveryView; at: number; now: number }) {
  const label = tickText(delivery, now - at).replace(/^✓+ /, "");
  // A message in review, declined or failed has no tick: only its words.
  const Icon = TICK_ICON[delivery.state as keyof typeof TICK_ICON] as typeof Check | undefined;
  const plain = Icon && !delivery.retry && !delivery.needsNewer;
  return (
    <span role="img" aria-label={label} title={label} className="flex items-center justify-end gap-1 text-[11px] leading-4 opacity-80">
      {Icon && <Icon aria-hidden className={cn("size-3.5", delivery.state === "read" && "stroke-[3]")} />}
      {!plain && <span aria-hidden>{label}</span>}
    </span>
  );
}

export interface ThreadBodyProps {
  data: ThreadData;
  meta: ThreadMeta;
  now: number;
  phone: boolean;
  /** Review id a decision is running for. */
  busy: string | null;
  notes: Readonly<Record<string, string>>;
  /** Handle each redirected message went to, by review id. */
  redirected: Readonly<Record<string, string>>;
  /** Review ids the owner just sent to the manager as a message. */
  sent?: ReadonlySet<string>;
  older: boolean;
  onOlder: () => void;
  onDecide: (message: ThreadMessageView, action: ReviewAction, to?: string) => void;
}

/** The messages, their cards and the lines that say what is happening. */
export function ThreadBody(p: ThreadBodyProps) {
  const { data, meta } = p;
  const { manager, friend, name } = threadParts(data, meta);
  const who = manager?.name ?? "Your manager";
  const rows = useMemo(() => data.messages.map((m) => ({ ...m, at: new Date(m.at).toISOString() })), [data.messages]);
  const lastMine = data.messages.reduce((n, m, i) => (m.mine ? i : n), -1);
  const unanswered = data.messages.slice(lastMine + 1);
  // The newest message no automatic reply came for; once decided, its own line says how it ended.
  const open = unanswered.findLast((m) => !m.mine && (m.desk === "failed" || m.desk === "off") && (!m.review || m.review.state === "direct"));
  // Central has read the newest message and asks nothing about it: said, as no answer follows.
  const newest = data.messages.at(-1);
  const read = newest?.reads && newest.desk === "manager" && newest.review?.state === "direct";
  // The reply desk's own messages don't end the manager's work on a Yes.
  const sinceManager = data.messages.slice(data.messages.reduce((n, m, i) => (m.mine && !m.auto ? i : n), -1) + 1);
  const replying = data.messages.some((m) => m.desk === "running") || meta.thread?.desk === "running";
  const reading = data.messages.some((m) => m.desk === "manager-running") || meta.thread?.desk === "manager-running";
  const choices = managerChoices(meta.overview);
  const givenTo = (m: ThreadMessageView): ThreadManager | null =>
    m.review?.state === "redirected" ? findManager(meta.overview, p.redirected[m.review.id] ?? "") : manager;

  const card = (m: ThreadMessageView) => {
    if (m.mine || !m.review) return null;
    const target = givenTo(m);
    const later = m.review.state === "waiting" ? data.waits?.find((i) => i.id === m.review!.id && goesByItself(i)) : undefined;
    const yes = m.review.state === "forwarded" || m.review.state === "redirected";
    return (
      <InboxRequest review={m.review} from={shown(m.who?.name ?? name)} text={m.missing ? null : m.text} file={m.file} manager={manager} reads={m.reads}
        givenTo={target} working={yes && target?.status === "working" && sinceManager.includes(m)} choices={choices} phone={p.phone}
        busy={p.busy === m.review.id} note={p.notes[m.review.id]} onDecide={(action, to) => p.onDecide(m, action, to)}
        handled={m.desk === "manager" || m.desk === "manager-running"} sent={p.sent?.has(m.review.id)}
        later={later && laterLine(who, later.heldUntil)} waits={unanswered.includes(m) && (!m.desk || m.desk === "off" || m.desk === "failed")} />
    );
  };

  return (
    <>
      <ChatLog rows={rows} now={p.now} label={`Conversation with ${name}`} senderOf={(m) => `${m.mine}/${m.who?.device}/${m.who?.name}`}
        more={data.more === true} older={p.older} onOlder={p.onOlder}
        renderRow={(row, run) => {
          const m = data.messages.find((x) => x.id === row.id)!;
          const speaker = m.who?.name ?? m.label;
          const mine = m.mine && (meta.thread?.kind !== "local" || speaker === "You");
          return (
            <ChatBubble key={row.id} id={row.id} side={mine ? "mine" : "theirs"} text={shown(m.text)} at={row.at} tight={run.tight} tail={run.tail} flash={run.flash}
              name={speaker === "You" ? undefined : shown(speaker)} animal={m.who?.animal} automatic={m.auto && m.desk !== "manager"}
              footer={m.mine && m.delivery ? <Tick delivery={m.delivery} at={m.at} now={p.now} /> : undefined} action={card(m)}>
              {m.file && <PeerFileBlock file={m.file} />}
            </ChatBubble>
          );
        }} />
      <div className={cn(CHAT_COLUMN, "flex flex-col gap-1 text-xs max-sm:px-2")}>
        {replying && <p role="status" className="animate-pulse py-1 text-muted-foreground motion-reduce:animate-none">{who} is replying…</p>}
        {reading && <p role="status" className="animate-pulse py-1 text-muted-foreground motion-reduce:animate-none">{readingLine(who)}</p>}
        {read && <p role="status" className="py-1 text-muted-foreground">{readLine(who)}</p>}
        {friend && data.thread.paused && <p role="status" className="py-1 text-tone-warning-fg">{PAUSED_LINE}</p>}
        {open && <p role="status" className={cn("py-1", open.desk === "failed" ? "text-tone-danger-fg" : "text-muted-foreground")}>{open.desk === "failed" ? failedLine(who, open.reads) : offLine(who)}</p>}
      </div>
    </>
  );
}

export interface ThreadHeaderProps {
  data: ThreadData;
  meta: ThreadMeta;
  now: number;
  phone: boolean;
  busy: boolean;
  onBack?: () => void;
  onMute: (span: Parameters<typeof muteTarget>[1]) => void;
  onNewTopic: () => void;
  onReplies: (on: boolean) => void;
  onDirect: (on: boolean) => void;
  onBlock: () => void;
}

/** Face, who it is, whether they are around, and the conversation's menu. */
export function ThreadHeader(p: ThreadHeaderProps) {
  const { manager, friend, contact, theirs, name, title, animal } = threadParts(p.data, p.meta);
  const off = p.busy || p.phone;
  const replies = contact?.perms.call === true;
  const waits = contact?.direct && !contact.blocked ? waitsLine(p.data.waits ?? [], manager?.name ?? "your manager") : null;
  return (
    <header className="flex items-center gap-2 border-b bg-background px-2 py-1.5">
      {p.onBack && <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 md:hidden" aria-label="Back to the list" onClick={p.onBack}><ArrowLeft aria-hidden /></Button>}
      {animalOf(animal) ? <ManagerAvatar animal={animal} call={name} size={36} />
        : <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full border bg-muted text-sm font-semibold text-muted-foreground">{name.charAt(0).toUpperCase()}</span>}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold" title={title}>{title}</h2>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {contact && <span>{presenceText(contact, p.now)}</span>}
          {friend && <Tooltip focusable side="bottom" content={MESSAGE_ONLY_HINT}><Badge variant="outline">{MESSAGE_ONLY}</Badge></Tooltip>}
          {contact?.direct !== undefined && !contact.blocked && (
            <DirectSwitch label={`Goes straight to ${manager?.name ?? "your manager"}`} checked={contact.direct} busy={p.busy} hint={p.phone ? PHONE_DECIDE_HINT : undefined} onChange={p.onDirect} />
          )}
          {waits && <p role="status" className="text-tone-warning-fg">{waits}</p>}
        </div>
      </div>
      {!p.data.orphan && (
        <Popover align="end" label="Conversation options" trigger={(t) => (
          <Button {...t} type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Conversation options"><MoreVertical aria-hidden /></Button>
        )}>
          <div className="flex flex-col items-stretch gap-1 p-2 [&_select]:min-h-11">
            <MuteControl name={name} mutedUntil={p.meta.thread?.mutedUntil} now={p.now} busy={p.busy} hint={p.phone ? "Muting works on your computer." : undefined} onMute={p.onMute} />
            {theirs && <Button type="button" variant="ghost" className="min-h-11 justify-start" onClick={p.onNewTopic}>New topic</Button>}
            {friend && contact && <>
              <Button type="button" variant="ghost" className="min-h-11 justify-start" disabled={off} onClick={() => p.onReplies(!replies)}>
                Turn automatic replies {replies ? "off" : "on"}
              </Button>
              <Button type="button" variant="ghost" className="min-h-11 justify-start text-tone-danger-fg" disabled={off || contact.blocked} onClick={p.onBlock}>
                {contact.blocked ? "Blocked" : "Block"}
              </Button>
            </>}
          </div>
        </Popover>
      )}
    </header>
  );
}

function Thread({ id, onBack, onChanged }: { id: string; onBack?: () => void; onChanged: () => void }) {
  const [data, setData] = useState<ThreadData | null>(null);
  const [meta, setMeta] = useState<ThreadMeta | null>(null);
  const [redirected, setRedirected] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [topic, setTopic] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [limit, setLimit] = useState(THREAD_PAGE);
  const [once] = useState(oneAtATime);
  const place = useDashboardPlace();
  const phone = place.local === false && !place.tunnel;

  const load = useCallback(async () => {
    try {
      const next = await fetchThreadData(id, limit);
      if (next.messages.some((m) => m.review?.state === "waiting" && !m.review.ask)) next.waits = (await fetchReview("waiting")).items.filter((i) => i.threadId === id);
      if (next.messages.some((m) => m.review?.state === "redirected")) {
        const items = (await fetchReview("redirected")).items;
        setRedirected(Object.fromEntries(items.flatMap((i) => (i.toHandle ? [[i.id, i.toHandle]] : []))));
      }
      setData(next);
      setError(null);
    } catch (err) {
      setError(couldnt("load this conversation", whyFailed(err)));
    }
  }, [id, limit]);
  const loadMeta = useCallback(async () => {
    try {
      const [overview, list] = await Promise.all([fetchPeers(), fetchThreads()]);
      setMeta({ overview, thread: list.threads.find((t) => t.id === id) ?? null });
    } catch (err) {
      setError(couldnt("load this conversation", whyFailed(err)));
    }
  }, [id]);
  useEffect(() => { void load(); return startVisiblePoll(load, INBOX_THREAD_POLL_MS); }, [load]);
  useEffect(() => { void loadMeta(); return startVisiblePoll(loadMeta, META_POLL_MS); }, [loadMeta]);
  const refresh = async () => { await Promise.all([load(), loadMeta()]); onChanged(); };

  const change = (what: string, job: () => Promise<unknown>) => once(async () => {
    setBusy("menu");
    setActionError(null);
    try {
      await job();
      await refresh();
    } catch (err) {
      setActionError(couldnt(what, whyFailed(err)));
    } finally {
      setBusy(null);
    }
  });

  if (!data || !meta) {
    return (
      <section aria-label="Conversation" className="flex h-full min-h-0 flex-col items-start gap-2 p-3 text-sm">
        {onBack && <Button type="button" variant="ghost" className="min-h-11 md:hidden" onClick={onBack}><ArrowLeft aria-hidden />Back</Button>}
        {error ? <p role="alert" className="text-tone-danger-fg">{error}</p> : <p role="status" className="text-muted-foreground">Loading…</p>}
      </section>
    );
  }

  const parts = threadParts(data, meta);
  const onDecide = (m: ThreadMessageView, action: ReviewAction, to?: string) => void once(async () => {
    const review = m.review!;
    setBusy(review.id);
    const target = findManager(meta.overview, to ?? "") ?? parts.manager;
    const note = await decide(actOn, { action, id: review.id, to, manager: target?.name ?? "That manager" });
    setNotes((n) => ({ ...n, [review.id]: note ?? "" }));
    if (action === "message" && note === null) setSent((ids) => new Set(ids).add(review.id));
    await refresh();
    setBusy(null);
  });

  return (
    <section aria-label="Conversation" className="flex h-full min-h-0 min-w-0 flex-col">
      <ThreadHeader data={data} meta={meta} now={Date.now()} phone={phone} busy={busy !== null} onBack={onBack}
        onMute={(span) => void change("change the mute", () => muteTarget({ thread: data.thread.id }, span))}
        onNewTopic={() => setTopic(true)}
        onReplies={(on) => void change("change automatic replies", () => setPerms(parts.contact!.deviceId, { call: on }))}
        onDirect={(on) => void change("change where their messages go", () => setPerms(parts.contact!.deviceId, { direct: on }))}
        onBlock={() => setBlocking(true)} />
      {(error || actionError) && <p role="alert" className="px-3 py-1 text-xs text-tone-danger-fg">{actionError ?? error}</p>}
      <ThreadBody data={data} meta={meta} now={Date.now()} phone={phone} busy={busy} notes={notes} redirected={redirected} sent={sent}
        older={data.more === true && data.messages.length < limit - THREAD_PAGE + 1} onOlder={() => setLimit((n) => n + THREAD_PAGE)} onDecide={onDecide} />
      {!data.orphan && (
        <ThreadComposer id={id} to={parts.name} topic={topic} onCancelTopic={() => setTopic(false)}
          send={async (text, file) => {
            if (topic) {
              const opened = await openThread(parts.theirs!, text, "");
              setTopic(false);
              onChanged();
              location.hash = conversationHref(`t:${opened.thread}`);
              return;
            }
            await postWithFile(data.thread.id, text, file);
            await refresh();
          }} />
      )}
      <ConfirmDialog open={blocking} destructive busy={busy !== null} title={`Block ${parts.name}?`} confirmLabel="Block"
        body="They can no longer reach you, and their waiting messages are turned away. You can unblock them later."
        onConfirm={() => { setBlocking(false); void change("block them", () => setBlocked(parts.contact!.deviceId, true)); }} onCancel={() => setBlocking(false)} />
    </section>
  );
}

/** One open conversation of the Inbox, filling its pane. `id` is a thread id, or the list's "t:<thread>" / "w:<thread>". */
export function InboxThread({ id, onBack, onChanged }: { id: string; onBack?: () => void; onChanged: () => void }) {
  const thread = id.replace(/^[tw]:/, "");
  // Keyed, so drafts, notes and loaded pages never carry over to another conversation.
  return <Thread key={thread} id={thread} onBack={onBack} onChanged={onChanged} />;
}
