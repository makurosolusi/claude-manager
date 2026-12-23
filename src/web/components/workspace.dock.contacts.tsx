import { useState, type MouseEvent } from "react";
import { AtSign, Ellipsis } from "lucide-react";
import { newestWith } from "@/components/inbox.new.tsx";
import { ContactOff } from "@/components/messages.off.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { conversationHref, type Conversation } from "@/lib/inbox.conversations.ts";
import { turnOn } from "@/lib/inbox.thread.view.ts";
import { QUOTE_EVENT } from "@/lib/selection.actions.ts";
import { mentionInsert } from "@/lib/workspace.mention.manager.ts";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { Face } from "@/components/inbox.list.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { acceptDevice, contactLine, deviceLine, groupContacts, managerName, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PeerProject } from "@/lib/peers.client.ts";
import { inboxPartHref, INBOX_PATH } from "@/lib/shell.routes.ts";

/** Manager lines a contact shows before "N more". */
const MANAGERS_SHOWN = 3;
/** Someone seen within this time counts as recently active. */
export const RECENT_MS = 24 * 3_600_000;
const BTN = "max-sm:h-11";
const LINE = "flex min-h-7 min-w-0 items-center gap-1.5 max-sm:min-h-11";

/** Where "Message <name>" goes: the newest conversation with that manager, else a new message with it chosen. */
export function messageHref(device: string, m: PeerManager, project: string, conversations: readonly Conversation[]): string {
  const name = managerName(m);
  const open = newestWith(conversations, { device, manager: { name, project }, local: false });
  return open ? conversationHref(open.id) : hashHref(INBOX_PATH, { new: m.handle });
}

/** The drawer around the card on a phone is a modal: its own Close runs first, so what opens next can take focus. */
export const closeDrawer = (e: { currentTarget: Element }) => e.currentTarget.closest("dialog")?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();

/** Puts the mention in the open chat's message box, at the cursor. */
function mention(e: MouseEvent<HTMLElement>, insert: string) {
  closeMenu(e, () => closeDrawer(e));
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
      <p className="text-[11px] text-muted-foreground">Managers</p>
      <ul className="flex min-w-0 flex-col">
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
        <button type="button" aria-expanded={false} onClick={() => setAll(true)} className={cn("min-h-7 self-start text-muted-foreground underline max-sm:min-h-11", FOCUS)}>{lines.length - shown.length} more</button>
      )}
    </>
  );
}

interface RowProps {
  contact: PeerContact; now: number; busy: boolean; onAct: (what: string, fn: () => Promise<unknown>) => void;
  /** This device's project names, for the shared-projects ticks. */
  myProjects?: readonly string[];
  /** Projects this device hides from everyone (shown, but not tickable). */
  hidden?: readonly string[];
  /** The conversations "Message <name>" may open. */
  conversations?: readonly Conversation[];
  /** A chat is open, so a manager can be mentioned in its message box. */
  canMention?: boolean;
}

/** One contact: dot, name (a click writes to that person), who it is and when last seen; the menu holds its managers and the projects of this device it may see. */
export function ContactRow({ contact: c, now, myProjects = [], hidden = [], conversations = [], canMention = false, busy, onAct }: RowProps) {
  const pending = c.state === "pending";
  const line = contactLine(c);
  const reachable = !pending && !c.blocked;
  const name = "min-w-28 flex-1 truncate text-left font-medium";
  return (
    <li className="flex min-w-0 flex-col gap-0.5 px-2 py-1 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        {c.online ? <LiveDot tone="success" label="Online" /> : <span role="img" aria-label="Offline" className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />}
        {reachable
          ? <button type="button" aria-label={`Write to ${c.name}`} title={`Write to ${c.name}`} onClick={(e) => { closeDrawer(e); openPeopleChat(c.deviceId); }} className={cn(name, "min-h-7 rounded-sm hover:underline max-sm:min-h-11", FOCUS)}>{c.name}</button>
          : <span title={c.name} className={cn(name, "py-1.5")}>{c.name}</span>}
        {pending ? (
          <span className="flex gap-2">
            <Button size="sm" className={BTN} disabled={busy} aria-label={`Accept ${c.name}`} onClick={() => onAct("accept", () => acceptDevice(c.deviceId))}>Accept</Button>
            <Button size="sm" variant="outline" className={BTN} disabled={busy} aria-label={`Decline ${c.name}`} onClick={() => onAct("decline", () => unlinkDevice(c.deviceId))}>Decline</Button>
          </span>
        ) : (
          <>
            {c.blocked && <Button size="xs" variant="outline" className={BTN} disabled={busy} aria-label={`Unblock ${c.name}`} onClick={() => onAct("unblock", () => setBlocked(c.deviceId, false))}>Unblock</Button>}
            <Popover label={`More about ${c.name}`} align="end"
              trigger={(t) => <Button size="icon-xs" variant="ghost" className="text-muted-foreground max-sm:size-11" aria-label={`Managers and projects of ${c.name}`} title="Managers and projects" {...t}><Ellipsis aria-hidden /></Button>}>
              <div className="flex w-64 max-w-full flex-col gap-1 p-3 text-xs">
                <ContactManagers projects={c.projects} device={c.name} link={reachable} canMention={canMention} conversations={conversations} />
                <fieldset className="flex min-w-0 flex-col gap-0.5" disabled={busy}>
                  <legend className="max-w-full break-words text-[11px] text-muted-foreground">Projects {c.name} may see</legend>
                  {myProjects.length === 0 && <p className="text-[11px] text-muted-foreground">This device has no projects with managers yet.</p>}
                  {myProjects.map((p) => {
                    const off = hidden.includes(p);
                    const label = off ? `${p} (hidden from everyone)` : p;
                    return (
                      <label key={p} className="flex min-h-8 items-center gap-2 max-sm:min-h-11">
                        <input type="checkbox" checked={!off && sharesProject(c.perms, p)} disabled={off}
                          onChange={() => onAct("change shared projects", () => setPerms(c.deviceId, projectPatch(c.perms, p)))} />
                        <span className="min-w-0 break-words">{label}</span>
                      </label>
                    );
                  })}
                </fieldset>
              </div>
            </Popover>
          </>
        )}
      </div>
      <p className="pl-4 text-[11px] break-words text-muted-foreground">{line ?? deviceLine(c, now)}</p>
      <ContactOff contact={c} settings={null} busy={busy} onTurnOn={(l) => onAct("turn their messages on", () => turnOn(l.device, l.on))} />
    </li>
  );
}

const active = (c: PeerContact, now: number): boolean => c.online || (c.lastSeen !== null && now - c.lastSeen < RECENT_MS);

/** Who the card shows and who waits behind "6 others": requests first, then who is online, then who was seen in the last day. */
export function splitContacts(contacts: readonly PeerContact[], now: number): { near: PeerContact[]; others: PeerContact[] } {
  const g = groupContacts([...contacts]);
  const people = [...g.mine, ...g.friends];
  return {
    near: [...g.requests, ...people.filter((c) => c.online), ...people.filter((c) => !c.online && active(c, now))],
    others: people.filter((c) => !active(c, now)).sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0)),
  };
}

const LIST = "flex flex-col divide-y rounded-md border";

/** The rows: who is around, then "6 others" which opens the rest (`panel`: everybody at once). */
export function ContactRows({ contacts, panel = false, ...row }: Omit<RowProps, "contact"> & { contacts: readonly PeerContact[]; panel?: boolean }) {
  const [all, setAll] = useState(false);
  const { near, others } = splitContacts(contacts, row.now);
  const open = panel || all;
  const { visible, left, more } = useShowMore(open ? [...near, ...others] : near, { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  return (
    <>
      {visible.length > 0 && <ul aria-label="Contacts" className={LIST}>{visible.map((c) => <ContactRow key={c.deviceId} contact={c} {...row} />)}</ul>}
      <ShowMore left={left} onMore={more} seeAll={open && !panel ? { href: inboxPartHref("/contacts") } : undefined} />
      {!open && others.length > 0 && (
        <button type="button" aria-expanded={false} onClick={() => setAll(true)} className={cn("min-h-7 self-start rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11", FOCUS)}>
          {others.length === 1 ? "1 other" : `${others.length} others`}
        </button>
      )}
    </>
  );
}
