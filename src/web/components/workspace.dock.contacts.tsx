import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { AtSign, Users } from "lucide-react";
import { newestWith } from "@/components/inbox.new.tsx";
import { ContactOff } from "@/components/messages.off.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { COMPOSER_ID } from "@/components/workspace.composer.tsx";
import { buildConversations, conversationHref, INVITE_HREF, type Conversation } from "@/lib/inbox.conversations.ts";
import { turnOn } from "@/lib/inbox.thread.view.ts";
import { QUOTE_EVENT } from "@/lib/selection.actions.ts";
import { mentionInsert } from "@/lib/workspace.mention.manager.ts";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { Face } from "@/components/inbox.list.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { cn } from "@/lib/cn.ts";
import { ReadError } from "@/components/read.error.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { whyOf } from "@/lib/managers.client.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { acceptDevice, contactLine, fetchPeers, fetchThreads, groupContacts, managerName, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PeerProject, type PeersOverview } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { onPeerDirectory } from "@/lib/use.managers.ts";
import { inboxPartHref, INBOX_PATH } from "@/lib/shell.routes.ts";

/** The card is read again this often while the tab is visible. */
export const CONTACTS_POLL_MS = 30_000;
/** Manager lines a contact shows before "N more". */
const MANAGERS_SHOWN = 3;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = "max-sm:h-11";
const LINE = "flex min-h-7 min-w-0 items-center gap-1.5 max-sm:min-h-11";

/** Where "Message <name>" goes: the newest conversation with that manager, else a new message with it chosen. */
export function messageHref(device: string, m: PeerManager, project: string, conversations: readonly Conversation[]): string {
  const name = managerName(m);
  const open = newestWith(conversations, { device, manager: { name, project }, local: false });
  return open ? conversationHref(open.id) : hashHref(INBOX_PATH, { new: m.handle });
}

/** The drawer around the card on a phone is a modal: its own Close runs first, so what opens next can take focus. */
const closeDrawer = (e: MouseEvent<HTMLElement>) => e.currentTarget.closest("dialog")?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();

/** Puts the mention in the open chat's message box, at the cursor. */
function mention(e: MouseEvent<HTMLElement>, insert: string) {
  closeDrawer(e);
  window.dispatchEvent(new CustomEvent<string>(QUOTE_EVENT, { detail: insert }));
}

/**
 * One line per manager: face, name, project. Ended managers show only when none is left running.
 * `link`: the name writes to it, and `canMention` adds the "@" button. Names are another device's: plain text only.
 */
function ContactManagers({ projects, device, link, canMention, conversations }: { projects: readonly PeerProject[]; device: string; link: boolean; canMention: boolean; conversations: readonly Conversation[] }) {
  const [all, setAll] = useState(false);
  const every = projects.flatMap((p) => p.managers.map((m) => ({ m, project: p.project })));
  const running = every.filter(({ m }) => m.status !== "exited");
  const lines = running.length > 0 ? running : every;
  const shown = all ? lines : lines.slice(0, MANAGERS_SHOWN);
  if (lines.length === 0) return null; // the row's own line says so
  return (
    <>
      <ul className="flex min-w-0 flex-col pl-4">
        {shown.map(({ m, project }) => {
          const name = managerName(m);
          const ended = m.status === "exited";
          const body = (
            <>
              <Face animal={m.animal} name={name} size={20} />
              {/* The name's 60% cap is of what face and "ended" leave, so the project keeps a readable share. */}
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span title={link ? `Message ${name}` : name} className={cn("max-w-[60%] shrink-0 truncate", ended && "text-muted-foreground")}>{name}</span>
                <span title={project} className="min-w-0 truncate text-muted-foreground">{project}</span>
              </span>
              {ended && <span className="shrink-0 text-[11px] text-muted-foreground">ended</span>}
            </>
          );
          return (
            <li key={m.handle}>
              <div className="flex min-w-0 items-center gap-1">
                {link
                  ? <a href={messageHref(device, m, project, conversations)} aria-label={`Message ${name}, ${project}${ended ? ", ended" : ""}`} className={cn(LINE, "flex-1 rounded-sm hover:bg-accent/50", FOCUS)}>{body}</a>
                  : <div className={cn(LINE, "flex-1")}>{body}</div>}
                {link && canMention && (
                  <button type="button" title="Mention in chat" aria-label={`Mention ${name} in chat`} onClick={(e) => mention(e, mentionInsert(m, project))}
                    className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground max-sm:size-11", FOCUS)}>
                    <AtSign aria-hidden className="size-3.5" />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {shown.length < lines.length && (
        <button type="button" aria-expanded={false} onClick={() => setAll(true)} className={cn("min-h-7 self-start pl-4 text-muted-foreground underline max-sm:min-h-11", FOCUS)}>{lines.length - shown.length} more</button>
      )}
    </>
  );
}

interface RowProps {
  contact: PeerContact; busy: boolean; open: boolean; onToggleOpen: () => void; onAct: (what: string, fn: () => Promise<unknown>) => void;
  /** This device's project names, for the shared-projects ticks. */
  myProjects?: readonly string[];
  /** Projects this device hides from everyone (shown, but not tickable). */
  hidden?: readonly string[];
  /** The conversations "Message <name>" may open. */
  conversations?: readonly Conversation[];
  /** A chat is open, so a manager can be mentioned in its message box. */
  canMention?: boolean;
}

/** One contact: dot, name, Your device/Friend, Write (their private chat), its managers, and (opened) the projects of this device it may see. */
export function ContactRow({ contact: c, myProjects = [], hidden = [], conversations = [], canMention = false, busy, open, onToggleOpen, onAct }: RowProps) {
  const pending = c.state === "pending";
  const line = contactLine(c);
  return (
    <li className="flex min-w-0 flex-col gap-1 px-2 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {c.online ? <LiveDot tone="success" label="Online" /> : <span role="img" aria-label="Offline" className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />}
        <button type="button" aria-expanded={open} onClick={onToggleOpen} title={c.name} className={cn("min-h-9 min-w-28 flex-1 truncate text-left font-medium max-sm:min-h-11", FOCUS)}>{c.name}</button>
        <span className="rounded-full border px-1.5 text-[11px]">{c.trust === "mine" ? "Your device" : "Friend"}</span>
        {pending ? (
          <span className="flex gap-2">
            <Button size="sm" className={BTN} disabled={busy} aria-label={`Accept ${c.name}`} onClick={() => onAct("accept", () => acceptDevice(c.deviceId))}>Accept</Button>
            <Button size="sm" variant="outline" className={BTN} disabled={busy} aria-label={`Decline ${c.name}`} onClick={() => onAct("decline", () => unlinkDevice(c.deviceId))}>Decline</Button>
          </span>
        ) : c.blocked ? <Button size="xs" variant="outline" className={BTN} disabled={busy} aria-label={`Unblock ${c.name}`} onClick={() => onAct("unblock", () => setBlocked(c.deviceId, false))}>Unblock</Button>
          : <Button size="xs" variant="outline" className={BTN} aria-label={`Write to ${c.name}`} onClick={(e) => { closeDrawer(e); openPeopleChat(c.deviceId); }}>Write</Button>}
      </div>
      {line && <p className="text-[11px] break-words text-muted-foreground">{line}</p>}
      <ContactOff contact={c} settings={null} busy={busy} onTurnOn={(l) => onAct("turn their messages on", () => turnOn(l.device, l.on))} />
      <ContactManagers projects={c.projects} device={c.name} link={!pending && !c.blocked} canMention={canMention} conversations={conversations} />
      {open && !pending && (
        <fieldset className="flex min-w-0 flex-col gap-0.5 border-t pt-1" disabled={busy}>
          <legend className="max-w-full break-words text-[11px] text-muted-foreground">Projects {c.name} may see</legend>
          {myProjects.length === 0 && <p className="text-[11px] text-muted-foreground">This device has no projects with managers yet.</p>}
          {myProjects.map((p) => {
            const off = hidden.includes(p);
            const label = off ? `${p} (hidden from everyone)` : p;
            return (
              <label key={p} className="flex min-h-9 items-center gap-2 max-sm:min-h-11">
                <input type="checkbox" checked={!off && sharesProject(c.perms, p)} disabled={off}
                  onChange={() => onAct("change shared projects", () => setPerms(c.deviceId, projectPatch(c.perms, p)))} />
                <span className="min-w-0 break-words">{label}</span>
              </label>
            );
          })}
        </fieldset>
      )}
    </li>
  );
}

/** The rows, requests first, then own devices, then friends; 5 at a time with "See all" (`panel`: 20, no "See all"). */
export function ContactRows({ contacts, panel = false, ...rest }: Omit<RowProps, "contact" | "open" | "onToggleOpen"> & { contacts: readonly PeerContact[]; openId: string | null; onOpen: (id: string) => void; panel?: boolean }) {
  const g = groupContacts([...contacts]);
  const { openId, onOpen, ...row } = rest;
  const { visible, left, more } = useShowMore([...g.requests, ...g.mine, ...g.friends], { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  return (
    <>
      <ul aria-label="Contacts" className="flex flex-col divide-y rounded-md border">
        {visible.map((c) => <ContactRow key={c.deviceId} contact={c} {...row} open={openId === c.deviceId} onToggleOpen={() => onOpen(openId === c.deviceId ? "" : c.deviceId)} />)}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={panel ? undefined : { href: inboxPartHref("/contacts") }} />
    </>
  );
}

/** What the Contacts card shows: the linked devices with their inline controls (`panel`: the expanded view). */
export function ContactsBody({ dataVersion = 0, panel = false }: { dataVersion?: number; panel?: boolean }) {
  const [data, setData] = useState<PeersOverview | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const contacts = data?.contacts;
  const load = useCallback(async () => {
    try {
      const [peers, threads] = await Promise.all([fetchPeers(), fetchThreads().then((t) => t.threads, (e: unknown) => {
        console.warn(`contacts widget: cannot read conversations, "Message" starts a new one: ${msg(e)}`);
        return [];
      })]);
      setData(peers);
      setConversations(buildConversations({ threads, waiting: [], telegram: null }));
      setError(null);
      setLoadError(null);
    } catch (e) {
      setLoadError(msg(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, CONTACTS_POLL_MS), [load]);
  useEffect(() => onPeerDirectory(() => void load()), [load]);
  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(couldnt(what, whyOf(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" className={BTN} onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {loadError && <ReadError what="load contacts" detail={loadError} onRetry={() => void load()} />}
      {!data && !error && !loadError && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {contacts?.length === 0 && (
        <EmptyState size="compact" icon={Users} title="No people yet" line="Send someone a code. Once they join, you can write to each other."
          action={{ label: "Connect someone", href: INVITE_HREF }} />
      )}
      {data && data.contacts.length > 0 && <ContactRows contacts={data.contacts} myProjects={data.me.projects.map((p) => p.project)} hidden={data.me.hidden}
        conversations={conversations} canMention={!!document.getElementById(COMPOSER_ID)}
        panel={panel} busy={busy} openId={openId} onOpen={(id) => setOpenId(id || null)} onAct={(what, fn) => void act(what, fn)} />}
    </div>
  );
}
