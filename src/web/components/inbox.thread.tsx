import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, Check, CheckCheck, Clock, MoreVertical } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ChatBubble } from "@/components/chat.bubble.tsx";
import { ChatLog } from "@/components/chat.log.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { ThreadComposer } from "@/components/inbox.composer.tsx";
import { InboxRequest } from "@/components/inbox.request.tsx";
import { animalOf, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { MuteControl } from "@/components/messages.mute.tsx";
import { PeerFileBlock, postWithFile, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { STATE_SAY, THREAD_SAY } from "@/lib/inbox.words.ts";
import {
  decide, findManager, managersBack, oneAtATime, ownNotDirect, shown,stateLine, switchesOff, THREAD_PAGE, tickText, turnOn,
  type DeliveryView, type Pace, type StateLine, type TurnOn, type WaitingItem,
} from "@/lib/inbox.thread.view.ts";
import { actOn, fetchReview, managerChoices, saveSettings, type MessageSettings, type ReviewAction, type ReviewItem } from "@/lib/messages.client.ts";
import {
  fetchPeers, fetchThreads, muteTarget, openThread, PEERS_PATH, presenceText, setBlocked,
  type PeerMessage, type PeersOverview, type PeerThread, type PeerThreadView,
} from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { useHeld } from "@/lib/held.use.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { apiJson, FilesError, whyFailed } from "@/lib/workspace.files.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";

export const INBOX_THREAD_POLL_MS = 2_000;
/** Names, presence and manager status change slowly; they are read less often than the messages. */
const META_POLL_MS = 10_000;

export type ThreadMessageView = PeerMessage & Pace & { delivery?: DeliveryView | null; file?: PeerFileView | null; /** Null when the words are not on this device. */ missing?: boolean };
export type ThreadData = Omit<PeerThreadView, "messages"> & { more?: boolean; messages: ThreadMessageView[]; /** No thread here: only waiting messages. */ orphan?: string };
export interface ThreadMeta { overview: PeersOverview; thread: PeerThread | null; settings: MessageSettings | null; /** Every message in the waiting list, with why it waits. */ waiting: readonly WaitingItem[] }

/** Messages that wait without a thread on this device, shaped as a conversation so they can still be decided. */
export function orphanThread(id: string, items: readonly ReviewItem[]): ThreadData | null {
  const mine = items.filter((i) => i.threadId === id);
  if (!mine.length) return null;
  return {
    orphan: mine[0]!.target,
    thread: { id, title: "", paused: false, members: [{ handle: `${mine[0]!.fromDevice}/human`, label: mine[0]!.name ?? "" }] }, // its device, so it can be blocked
    messages: mine.map((i) => {
      const name = i.name ?? THREAD_SAY().unknownDevice;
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
  const name = shown(people.map((p) => p.name).join(" + ") || data.thread.title || THREAD_SAY().conversation);
  const device = person ? shown(person.device) : null;
  const place = !theirs || !device ? null : contact?.trust === "mine" || /computer/i.test(device) ? device : THREAD_SAY().computerOf(device);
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
  /** A paired phone: it answers requests and blocks, the rest works on the computer. */
  phone: boolean;
  /** Review id a decision is running for, LINE while the line's button works, or CHECKING. */
  busy: string | null;
  /** What the last press led to, by review id; LINE for the line's button. */
  notes: Readonly<Record<string, string>>;
  /** Handle each redirected message went to, by review id. */
  redirected: Readonly<Record<string, string>>;
  older: boolean;
  onOlder: () => void;
  onDecide: (message: ThreadMessageView, action: ReviewAction, to?: string) => void;
  /** The line's button: `message` is the one it gives to the manager ("go"). */
  onLine: (kind: LineAct["kind"], message: ThreadMessageView | null) => void;
}
type LineAct = NonNullable<StateLine["act"]>;
export const LINE = "line";
/** What is shown comes from an earlier visit and was not read again yet: every button waits. */
export const CHECKING = "checking";

/** The message the line speaks of: one being read, else the newest the other side wrote since we answered. */
function lineMessage(messages: readonly ThreadMessageView[]): ThreadMessageView | null {
  const since = messages.slice(messages.findLastIndex((m) => m.mine) + 1);
  const open = since.findLast((m) => m.desk === "running" || m.desk === "manager-running") ?? since.at(-1);
  if (open) return open;
  // Our manager or an automatic reply wrote last: these two still need saying, until the owner writes.
  const at = messages.findLastIndex((m) => !m.mine);
  const theirs = messages[at];
  return (theirs?.why === "terminal" || theirs?.why === "loop") && messages.slice(at + 1).every((m) => m.who?.name !== "You") ? theirs : null;
}

/** The switches that hold this conversation back, as the changes that turn them on; null when none does. `message`: the one the line speaks of. */
export function threadOff(data: ThreadData, meta: ThreadMeta, message: ThreadMessageView | null): TurnOn | null {
  const { theirs, contact } = threadParts(data, meta);
  const handles = [...data.thread.members.map((m) => m.handle), ...(data.orphan ? [data.orphan] : [])];
  if (theirs) return switchesOff(contact, meta.settings, handles) ?? (message?.why === "off" ? ownNotDirect(contact) : null);
  const settings = managersBack(meta.settings, handles); // our managers with each other
  return settings.length ? { perms: {}, settings } : null;
}

/** The messages, the requests under them, and one line that says what is happening. */
export function ThreadBody(p: ThreadBodyProps) {
  const { data, meta } = p;
  const { manager, theirs, contact, name } = threadParts(data, meta);
  const rows = useMemo(() => data.messages.map((m) => ({ ...m, at: new Date(m.at).toISOString() })), [data.messages]);
  const message = lineMessage(data.messages);
  const line = stateLine({
    manager: manager?.name ?? null, other: name, device: shown(contact?.name ?? (theirs ? message?.who?.device : undefined) ?? name), now: p.now, message,
    stopAll: meta.settings?.stopAll === true, off: threadOff(data, meta, message) !== null, paused: data.thread.paused,
    item: meta.waiting.find((i) => i.id === message?.review?.id),
  });
  const choices = managerChoices(meta.overview);
  const card = (m: ThreadMessageView) => {
    if (m.mine || !m.review) return null;
    const { id, state } = m.review;
    return (
      <InboxRequest review={m.review} from={shown(m.who?.name ?? name)} text={m.missing ? null : m.text} file={m.file} choices={choices} phone={p.phone}
        manager={state === "redirected" ? findManager(meta.overview, p.redirected[id] ?? "") : manager} busy={p.busy === id || p.busy === CHECKING} note={p.notes[id]} onDecide={(action, to) => p.onDecide(m, action, to)} />
    );
  };

  return (
    <>
      <ChatLog rows={rows} now={p.now} label={THREAD_SAY().with(name)} senderOf={(m) => `${m.mine}/${m.who?.device}/${m.who?.name}`}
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
      {line && (
        <div className={cn(CHAT_COLUMN, "text-xs max-sm:px-2")}>
          <div className="flex flex-wrap items-center gap-x-2 py-1">
            <p role="status" className={cn("[overflow-wrap:anywhere]", line.tone === "danger" ? "text-tone-danger-fg" : line.tone === "warning" ? "text-tone-warning-fg" : "text-muted-foreground")}>{line.live && <ActMark act="think" size={12} className="mr-1 align-middle" />}{line.text}</p>
            {line.act && (p.phone ? <span className="text-muted-foreground">{STATE_SAY().phoneHint}</span>
              : <Button type="button" size="sm" variant="link" className="min-h-11 px-0 text-xs underline sm:h-6" disabled={p.busy !== null} onClick={() => p.onLine(line.act!.kind, message)}>{line.act.label}</Button>)}
          </div>
          {p.notes[LINE] && <p role="alert" className="pb-1 text-tone-warning-fg">{p.notes[LINE]}</p>}
        </div>
      )}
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
  onBlock: () => void;
}

/** Face, who it is, whether they are around, and the conversation's menu. */
export function ThreadHeader(p: ThreadHeaderProps) {
  const { friend, contact, theirs, name, title, animal } = threadParts(p.data, p.meta);
  const { orphan } = p.data;
  const block = friend && contact;
  return (
    <header className="flex items-center gap-2 border-b bg-background px-2 py-1.5">
      {p.onBack && <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 md:hidden" aria-label={THREAD_SAY().back} onClick={p.onBack}><ArrowLeft aria-hidden /></Button>}
      {animalOf(animal) ? <ManagerAvatar animal={animal} call={name} size={36} />
        : <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{name.charAt(0).toUpperCase()}</span>}
      <div className="min-w-0 flex-1">
        <h2 className="truncate text-sm font-semibold" title={title}>{title}</h2>
        {contact && <p className="text-xs text-muted-foreground">{contact.blocked ? THREAD_SAY().blocked : presenceText(contact, p.now)}</p>}
      </div>
      {(!orphan || block) && (
        <Popover align="end" label={THREAD_SAY().options} trigger={(t) => (
          <Button {...t} type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={THREAD_SAY().options}><MoreVertical aria-hidden /></Button>
        )}>
          <div className="flex flex-col items-stretch gap-1 p-2 [&_select]:min-h-11">
            {!orphan && <MuteControl name={name} mutedUntil={p.meta.thread?.mutedUntil} now={p.now} busy={p.busy} hint={p.phone ? THREAD_SAY().muteHint : undefined} onMute={p.onMute} />}
            {!orphan && theirs && <Button type="button" variant="ghost" className="min-h-11 justify-start" onClick={p.onNewTopic}>{THREAD_SAY().newTopic}</Button>}
            {block && (
              <Button type="button" variant="ghost" className="min-h-11 justify-start text-tone-danger-fg" disabled={p.busy || contact.blocked} onClick={p.onBlock}>
                {contact.blocked ? THREAD_SAY().blocked : THREAD_SAY().block}
              </Button>
            )}
          </div>
        </Popover>
      )}
    </header>
  );
}

/** Takes back Stop all, or turns every switch that holds these messages on again. Returns what went wrong, else null. */
async function lineAct(kind: "resume" | "on", device: string | null, off: TurnOn | null): Promise<string | null> {
  try {
    if (kind === "resume") await saveSettings({ stopAll: false });
    else if (off) await turnOn(device, off);
    return null;
  } catch (err) {
    return COULDNT()(kind === "resume" ? THREAD_SAY().resume : THREAD_SAY().turnOn, whyFailed(err));
  }
}

function Thread({ id, onBack, onChanged }: { id: string; onBack?: () => void; onChanged: () => void }) {
  const { data = null, hold: holdData } = useHeld<ThreadData>(`page:inbox.thread?id=${encodeURIComponent(id)}`);
  const { data: meta = null, hold: holdMeta } = useHeld<ThreadMeta>(`page:inbox.meta?id=${encodeURIComponent(id)}`);
  const { data: redirected = {}, hold: holdRedirected } = useHeld<Record<string, string>>(`page:inbox.redirected?id=${encodeURIComponent(id)}`);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [working, setBusy] = useState<string | null>(null);
  const [read, setRead] = useState({ data: false, meta: false });
  const busy = read.data && read.meta ? working : CHECKING;
  const [topic, setTopic] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [limit, setLimit] = useState(THREAD_PAGE);
  const [once] = useState(oneAtATime);
  const place = useDashboardPlace();
  const phone = place.local === false && !place.tunnel;

  const load = useCallback(async () => {
    try {
      const next = await fetchThreadData(id, limit);
      if (next.messages.some((m) => m.review?.state === "redirected")) {
        const items = (await fetchReview("redirected")).items;
        holdRedirected(Object.fromEntries(items.flatMap((i) => (i.toHandle ? [[i.id, i.toHandle]] : []))));
      }
      holdData(next);
      setRead((r) => ({ ...r, data: true })); setError(null);
    } catch (err) {
      setError(COULDNT()(THREAD_SAY().loadWhat, whyFailed(err)));
    }
  }, [id, limit, holdData, holdRedirected]);
  const loadMeta = useCallback(async () => {
    try {
      const [overview, list, review] = await Promise.all([fetchPeers(), fetchThreads(), fetchReview("waiting")]);
      holdMeta({ overview, thread: list.threads.find((t) => t.id === id) ?? null, settings: review.settings, waiting: review.items });
      setRead((r) => ({ ...r, meta: true }));
    } catch (err) {
      setError(COULDNT()(THREAD_SAY().loadWhat, whyFailed(err)));
    }
  }, [id, holdMeta]);
  useEffect(() => { void load(); return startVisiblePoll(load, INBOX_THREAD_POLL_MS); }, [load]);
  useEffect(() => { void loadMeta(); return startVisiblePoll(loadMeta, META_POLL_MS); }, [loadMeta]);
  const refresh = async () => { await Promise.all([load(), loadMeta()]); onChanged(); };

  const change = (what: string, job: () => Promise<unknown>) => once(async () => {
    setBusy("menu"); setActionError(null);
    try {
      await job(); await refresh();
    } catch (err) {
      setActionError(COULDNT()(what, whyFailed(err)));
    } finally {
      setBusy(null);
    }
  });

  if (!data || !meta) {
    return (
      <section aria-label={THREAD_SAY().conversation} className="flex h-full min-h-0 flex-col items-start gap-2 p-3 text-sm">
        {onBack && <Button type="button" variant="ghost" className="min-h-11 md:hidden" onClick={onBack}><ArrowLeft aria-hidden />{THREAD_SAY().backShort}</Button>}
        {error ? <p role="alert" className="text-tone-danger-fg">{error}</p> : <p role="status" className="text-muted-foreground">{THREAD_SAY().loading}</p>}
      </section>
    );
  }

  const parts = threadParts(data, meta);
  const onDecide = (m: ThreadMessageView, action: ReviewAction, to?: string) => void once(async () => {
    const review = m.review!;
    setBusy(review.id);
    const target = findManager(meta.overview, to ?? "") ?? parts.manager;
    const note = await decide(actOn, { action, id: review.id, to, manager: target?.name ?? THREAD_SAY().thatManager });
    setNotes((n) => ({ ...n, [action === "message" ? LINE : review.id]: note ?? "" }));
    await refresh(); setBusy(null);
  });
  const onLine: ThreadBodyProps["onLine"] = (kind, message) => {
    if (kind === "go") { if (message) onDecide(message, "message"); return; }
    void once(async () => {
      setBusy(LINE);
      const note = await lineAct(kind, parts.contact?.deviceId ?? null, threadOff(data, meta, message));
      setNotes((n) => ({ ...n, [LINE]: note ?? "" }));
      await refresh(); setBusy(null);
    });
  };

  return (
    <section aria-label={THREAD_SAY().conversation} className="flex h-full min-h-0 min-w-0 flex-col">
      <ThreadHeader data={data} meta={meta} now={Date.now()} phone={phone} busy={busy !== null} onBack={onBack}
        onMute={(span) => void change(THREAD_SAY().mute,() => muteTarget({ thread: data.thread.id }, span))}
        onNewTopic={() => setTopic(true)} onBlock={() => setBlocking(true)} />
      {(error || actionError) && <p role="alert" className="px-3 py-1 text-xs text-tone-danger-fg">{actionError ?? error}</p>}
      <ThreadBody data={data} meta={meta} now={Date.now()} phone={phone} busy={busy} notes={notes} redirected={redirected}
        older={data.more === true && data.messages.length < limit - THREAD_PAGE + 1} onOlder={() => setLimit((n) => n + THREAD_PAGE)} onDecide={onDecide} onLine={onLine} />
      {!data.orphan && (
        <ThreadComposer id={id} to={parts.name} topic={topic} onCancelTopic={() => setTopic(false)}
          send={async (text, file) => {
            if (topic) {
              const opened = await openThread(parts.theirs!, text, "");
              setTopic(false); onChanged();
              location.hash = conversationHref(`t:${opened.thread}`);
              return;
            }
            await postWithFile(data.thread.id, text, file);
            await refresh();
          }} />
      )}
      <ConfirmDialog open={blocking} destructive busy={busy !== null} title={THREAD_SAY().blockTitle(parts.name)} confirmLabel={THREAD_SAY().block} body={THREAD_SAY().blockBody}
        onConfirm={() => { setBlocking(false); void change(THREAD_SAY().blockThem,() => setBlocked(parts.contact!.deviceId, true)); }} onCancel={() => setBlocking(false)} />
    </section>
  );
}

/** One open conversation of the Inbox, filling its pane. `id` is a thread id, or the list's "t:<thread>" / "w:<thread>". */
export function InboxThread({ id, onBack, onChanged }: { id: string; onBack?: () => void; onChanged: () => void }) {
  const thread = id.replace(/^[tw]:/, "");
  // Keyed, so drafts, notes and loaded pages never carry over to another conversation.
  return <Thread key={thread} id={thread} onBack={onBack} onChanged={onChanged} />;
}
