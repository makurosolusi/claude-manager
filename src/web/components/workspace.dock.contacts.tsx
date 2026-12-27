import { useState, type MouseEvent } from "react";
import { AtSign, CircleCheck, Ellipsis, Wifi, WifiOff } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { newestWith } from "@/components/inbox.new.tsx";
import { ContactOff } from "@/components/messages.off.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { closeMenu } from "@/components/manager.session.menu.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { openPeopleChat } from "@/components/people.float.tsx";
import { conversationHref, type Conversation } from "@/lib/inbox.conversations.ts";
import { turnOn } from "@/lib/inbox.thread.view.ts";
import { QUOTE_EVENT } from "@/lib/selection.actions.ts";
import { mentionInsert } from "@/lib/workspace.mention.manager.ts";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Face } from "@/components/inbox.list.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { acceptDevice, contactLine, deviceLine, groupContacts, managerName, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PeerProject } from "@/lib/peers.client.ts";
import { inboxPartHref, INBOX_PATH } from "@/lib/shell.routes.ts";

export const SAY = words(
  {
    managers: "Managers", message: (name: string) => `Message ${name}`, messageIn: (name: string, project: string, ended: boolean) => `Message ${name}, ${project}${ended ? ", ended" : ""}`,
    ended: "ended", mention: "Mention in chat", mentionOf: (name: string) => `Mention ${name} in chat`, more: (n: number) => `${n} more`, online: "Online", offline: "Offline",
    write: (name: string) => `Write to ${name}`, accept: "Accept", acceptOf: (name: string) => `Accept ${name}`, decline: "Decline", declineOf: (name: string) => `Decline ${name}`,
    unblock: "Unblock", unblockOf: (name: string) => `Unblock ${name}`, about: (name: string) => `More about ${name}`, both: "Managers and projects",
    bothOf: (name: string) => `Managers and projects of ${name}`, maySee: (name: string) => `Projects ${name} may see`, noProjects: "This device has no projects with managers yet.",
    hiddenAll: (project: string) => `${project} (hidden from everyone)`, contacts: "Contacts", others: (n: number) => (n === 1 ? "1 other" : `${n} others`),
    doAccept: "accept", doDecline: "decline", doUnblock: "unblock", doShare: "change shared projects", doMessagesOn: "turn their messages on",
  },
  {
    managers: "Manager", message: (name) => `Kirim pesan ke ${name}`, messageIn: (name, project, ended) => `Kirim pesan ke ${name}, ${project}${ended ? ", sudah berakhir" : ""}`,
    ended: "berakhir", mention: "Sebut di chat", mentionOf: (name) => `Sebut ${name} di chat`, more: (n) => `${fmtInt(n)} lagi`, online: "Online", offline: "Offline",
    write: (name) => `Kirim pesan ke ${name}`, accept: "Terima", acceptOf: (name) => `Terima ${name}`, decline: "Tolak", declineOf: (name) => `Tolak ${name}`,
    unblock: "Buka blokir", unblockOf: (name) => `Buka blokir ${name}`, about: (name) => `Selengkapnya tentang ${name}`, both: "Manager dan proyek",
    bothOf: (name) => `Manager dan proyek ${name}`, maySee: (name) => `Proyek yang boleh dilihat ${name}`, noProjects: "Perangkat ini belum punya proyek dengan manager.",
    hiddenAll: (project) => `${project} (disembunyikan dari semua orang)`, contacts: "Kontak", others: (n) => `${fmtInt(n)} lainnya`,
    doAccept: "menerima", doDecline: "menolak", doUnblock: "membuka blokir", doShare: "mengubah proyek yang dibagikan", doMessagesOn: "menyalakan pesan mereka",
  },
);

/** Manager lines a contact shows before "N more". */
const MANAGERS_SHOWN = 3;
/** Someone seen within this time counts as recently active. */
export const RECENT_MS = 24 * 3_600_000;
const BTN = TAP;
const LINE = "flex min-h-7 min-w-0 items-center gap-1.5 max-sm:min-h-11";

/** Where "Message <name>" goes: the newest conversation with that manager, else a new message with it chosen. */
export function messageHref(device: string, m: PeerManager, project: string, conversations: readonly Conversation[]): string {
  const name = managerName(m);
  const open = newestWith(conversations, { device, manager: { name, project }, local: false });
  return open ? conversationHref(open.id) : hashHref(INBOX_PATH, { new: m.handle });
}

/** The drawer around the card on a phone is a modal: its own Close runs first, so what opens next can take focus. */
export const closeDrawer = (e: { currentTarget: Element }) => e.currentTarget.closest("dialog")?.querySelector<HTMLButtonElement>("button[data-panel-close]")?.click();

/** Puts the mention in the open chat's message box, at the cursor. */
export function mention(e: MouseEvent<HTMLElement>, insert: string) {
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
  const { visible, pager } = usePager(lines, SHOW_MORE_WIDGET);
  const shown = all ? visible : lines.slice(0, MANAGERS_SHOWN);
  if (lines.length === 0) return null; // the row's own line says so
  const t = SAY();
  return (
    <>
      <p className="text-[11px] text-muted-foreground">{t.managers}</p>
      <ul className="flex min-w-0 flex-col">
        {shown.map(({ m, project }) => {
          const name = managerName(m);
          const ended = m.status === "exited";
          const body = (
            <>
              <Face animal={m.animal} name={name} size={20} />
              {/* The name's 60% cap is of what face and "ended" leave, so the project keeps a readable share. */}
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                <span title={link ? t.message(name) : name} className={cn("max-w-[60%] shrink-0 truncate", ended && "text-muted-foreground")}>{name}</span>
                <ProjectName name={project} className="text-muted-foreground" />
              </span>
              {ended && <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"><CircleCheck aria-hidden className="size-3 shrink-0" />{t.ended}</span>}
            </>
          );
          return (
            <li key={m.handle}>
              <div className="flex min-w-0 items-center gap-1">
                {link
                  ? <a href={messageHref(device, m, project, conversations)} aria-label={t.messageIn(name, project, ended)} className={cn(LINE, "flex-1 rounded-sm hover:bg-accent/50", FOCUS)}>{body}</a>
                  : <div className={cn(LINE, "flex-1")}>{body}</div>}
                {link && canMention && (
                  <button type="button" title={t.mention} aria-label={t.mentionOf(name)} onClick={(e) => mention(e, mentionInsert(m, project))}
                    className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground", TAP, FOCUS)}>
                    <AtSign aria-hidden className="size-3.5" />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {all && <Pager {...pager} label={t.managers} />}
      {!all && shown.length < lines.length && (
        <button type="button" aria-expanded={false} onClick={() => setAll(true)} className={cn("min-h-7 self-start text-muted-foreground underline max-sm:min-h-11", FOCUS)}>{t.more(lines.length - shown.length)}</button>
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

/** One contact: online or offline picture, name (a click writes to that person), who it is and when last seen; the menu holds its managers and the projects of this device it may see. */
export function ContactRow({ contact: c, now, myProjects = [], hidden = [], conversations = [], canMention = false, busy, onAct }: RowProps) {
  const pending = c.state === "pending";
  const line = contactLine(c);
  const reachable = !pending && !c.blocked;
  const name = "min-w-28 flex-1 truncate text-left font-medium";
  const t = SAY();
  return (
    <li className="flex min-w-0 flex-col gap-0.5 px-2 py-1 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2">
        {c.online
          ? <span className="inline-flex shrink-0"><Wifi aria-hidden className="size-3 text-tone-success-fg" /><span className="sr-only">{t.online}</span></span>
          : <span role="img" aria-label={t.offline} className="inline-flex shrink-0"><WifiOff aria-hidden className="size-3 text-muted-foreground" /></span>}
        {reachable
          ? <button type="button" aria-label={t.write(c.name)} title={t.write(c.name)} onClick={(e) => { closeDrawer(e); openPeopleChat(c.deviceId); }} className={cn(name, "min-h-7 rounded-sm hover:underline max-sm:min-h-11", FOCUS)}>{c.name}</button>
          : <span title={c.name} className={cn(name, "py-1.5")}>{c.name}</span>}
        {pending ? (
          <span className={cn("flex gap-2", TAP_ROW)}>
            <Button size="xs" className={BTN} disabled={busy} aria-label={t.acceptOf(c.name)} onClick={() => onAct(t.doAccept, () => acceptDevice(c.deviceId))}>{t.accept}</Button>
            <Button size="xs" variant="ghost" className={BTN} disabled={busy} aria-label={t.declineOf(c.name)} onClick={() => onAct(t.doDecline, () => unlinkDevice(c.deviceId))}>{t.decline}</Button>
          </span>
        ) : (
          <>
            {c.blocked && <Button size="xs" variant="outline" className={BTN} disabled={busy} aria-label={t.unblockOf(c.name)} onClick={() => onAct(t.doUnblock, () => setBlocked(c.deviceId, false))}>{t.unblock}</Button>}
            <Popover label={t.about(c.name)} align="end"
              trigger={(p) => <Button size="icon-xs" variant="ghost" className={cn("text-muted-foreground max-sm:ml-1", TAP)} aria-label={t.bothOf(c.name)} title={t.both} {...p}><Ellipsis aria-hidden /></Button>}>
              <div className="flex w-64 max-w-full flex-col gap-1 p-3 text-xs">
                <ContactManagers projects={c.projects} device={c.name} link={reachable} canMention={canMention} conversations={conversations} />
                <fieldset className="flex min-w-0 flex-col gap-0.5" disabled={busy}>
                  <legend className="max-w-full break-words text-[11px] text-muted-foreground">{t.maySee(c.name)}</legend>
                  {myProjects.length === 0 && <p className="text-[11px] text-muted-foreground">{t.noProjects}</p>}
                  {myProjects.map((p) => {
                    const off = hidden.includes(p);
                    const label = off ? t.hiddenAll(p) : p;
                    return (
                      <label key={p} className="flex min-h-8 items-center gap-2 max-sm:min-h-11">
                        <input type="checkbox" checked={!off && sharesProject(c.perms, p)} disabled={off}
                          onChange={() => onAct(t.doShare,() => setPerms(c.deviceId, projectPatch(c.perms, p)))} />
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
      <div className="pl-4 empty:hidden"><ContactOff contact={c} settings={null} busy={busy} onTurnOn={(l) => onAct(t.doMessagesOn,() => turnOn(l.device, l.on))} /></div>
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

const LIST = "flex flex-col gap-1.5";

/** The rows: who is around in pages, then "6 others" which adds the rest (`panel`: everybody at once, growing). */
export function ContactRows({ contacts, panel = false, ...row }: Omit<RowProps, "contact"> & { contacts: readonly PeerContact[]; panel?: boolean }) {
  const [all, setAll] = useState(false);
  const { near, others } = splitContacts(contacts, row.now);
  const open = panel || all;
  const list = open ? [...near, ...others] : near;
  const grown = useShowMore(list, { initial: SHOW_MORE_PANEL });
  const paged = usePager(list, SHOW_MORE_WIDGET);
  const visible = panel ? grown.visible : paged.visible;
  // To the page where the others begin, else the click would seem to do nothing.
  const openOthers = () => { setAll(true); paged.pager.onPage(Math.floor(near.length / SHOW_MORE_WIDGET)); };
  return (
    <>
      {visible.length > 0 && <ul aria-label={SAY().contacts}className={LIST}>{visible.map((c) => <ContactRow key={c.deviceId} contact={c} {...row} />)}</ul>}
      {!panel && <Pager {...paged.pager} label={SAY().contacts} />}
      <ShowMore left={panel ? grown.left : 0} onMore={grown.more} seeAll={open && !panel ? { href: inboxPartHref("/contacts") } : undefined} />
      {!open && others.length > 0 && (
        <button type="button" aria-expanded={false} onClick={openOthers}className="focus-ring-inset min-h-7 self-start rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground max-sm:min-h-11">
          {SAY().others(others.length)}
        </button>
      )}
    </>
  );
}
