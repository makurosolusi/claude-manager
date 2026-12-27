import { useRef, useState, type ReactNode } from "react";
import { Bot, Laptop, WifiOff, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Face } from "@/components/inbox.list.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { Input } from "@/components/ui/input.tsx";
import { closeDrawer, mention, messageHref } from "@/components/workspace.dock.contacts.tsx";
import { MARK_TEXT, StateMark } from "@/components/workspace.projects.mark.tsx";
import { cn } from "@/lib/cn.ts";
import type { Conversation } from "@/lib/inbox.conversations.ts";
import type { PeersOverview } from "@/lib/peers.client.ts";
import { reachRows, type Reach } from "@/lib/workspace.dock.reach.ts";
import { filterChoices, sections } from "@/lib/workspace.mention.manager.ts";
import { askReveal } from "@/lib/workspace.sidebar.reveal.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";
import { words } from "../../lang/lang.ts";

// The managers of the People card: every one that can be reached, by device and project, with what it does now.

/** Managers a page; with more there is a search too. */
export const REACH_PAGE = 8;

/** The heading of a part of the People card, its icon left of the words. */
export function PartHead({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <h3 className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{children}</span>
    </h3>
  );
}

const SAY = words(
  {
    managers: "Managers", find: "Find a manager", none: "Nothing by that name", offline: (seen: string) => `Offline · ${seen}`,
    open: (name: string, where: string) => `Open the chat of ${name}, ${where}`, message: (name: string, where: string) => `Message ${name}, ${where}`,
  },
  {
    managers: "Manager", find: "Cari manager", none: "Tidak ada dengan nama itu", offline: (seen) => `Offline · ${seen}`,
    open: (name, where) => `Buka chat ${name}, ${where}`, message: (name, where) => `Kirim pesan ke ${name}, ${where}`,
  },
);

interface Props {
  peers: PeersOverview; /** This computer's managers, as the project list has them (`ownRows`). */ own: readonly Reach[]; now: number;
  /** A chat is open, so a manager can be named in its message box. */ canMention: boolean;
  /** The conversations a message may go on in. */ conversations: readonly Conversation[];
}

const keyOf = (r: Reach) => r.choice.handle;

/**
 * One group of a part in its own box: a computer, or the contacts. `note` stands at the right end of its head, or under the name
 * when both don't fit: the head hangs by the icon's width (pl-7), which icon and name take back (-ml-5).
 */
export function Group({ name, icon: Icon, note, noteIcon: NoteIcon, label, className, children }: { name: string; icon: LucideIcon; note?: string; noteIcon?: LucideIcon; label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border", className)}>
      <p className="flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-x-1.5 border-b bg-muted py-1 pr-2 pl-7 text-xs font-medium">
        <span className="-ml-5 inline-flex max-w-[calc(100%+1.25rem)] min-w-0 items-center gap-1.5">
          <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span title={name} className="min-w-0 truncate">{name}</span>
        </span>
        {note && <span className="inline-flex flex-none items-center gap-1 font-normal text-muted-foreground">{NoteIcon && <NoteIcon aria-hidden className="size-3 shrink-0" />}{note}</span>}
      </p>
      <div className="flex min-w-0 flex-col py-1">{children}</div>
    </div>
  );
}

/** One manager; a click opens its chat (this computer), names it in the open message box, or without one starts a message. */
function ReachRow({ r, canMention, conversations }: { r: Reach } & Pick<Props, "canMention" | "conversations">) {
  const { choice: c, manager } = r;
  const t = SAY();
  const where = [c.project, r.chat ? r.chat.title : c.device, r.words].filter(Boolean).join(", ");
  // The ring stays inside: the box around the row would cut an outer one off.
  const look = "focus-ring-inset flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-sm px-2 text-left text-xs hover:bg-accent/50 max-sm:min-h-11";
  const body = (
    <>
      <Face animal={c.animal} name={c.name} size={20} />
      <span className={cn("flex-none truncate font-medium", r.chat?.title ? "max-w-[40%]" : "max-w-full")}>{c.name}</span>
      {r.chat?.title && <span className="min-w-0 flex-1 truncate text-muted-foreground">{r.chat.title}</span>}
      <span className={cn("ml-auto flex min-w-0 items-center gap-1", r.chat?.title && "max-w-[45%] flex-none", r.mark ? MARK_TEXT[r.mark] : "text-muted-foreground")}>{r.mark ? <StateMark mark={r.mark} /> : r.rest && <span className="inline-flex size-5 flex-none items-center justify-center"><ActMark act={r.rest} size={12} still /></span>}<span className="truncate">{r.words}</span></span>
    </>
  );
  const own = r.chat;
  // The project list shows the chat's row too: a click also says where the chat lives.
  if (own) return <a href={own.href} aria-label={t.open(c.name, where)} title={own.title || undefined} onClick={(e) => { askReveal(own.id); closeDrawer(e); }} className={look}>{body}</a>;
  if (canMention || !manager) return <button type="button" aria-label={t.message(c.name, where)} title={c.task ?? undefined} onClick={(e) => mention(e, c.insert)} className={look}>{body}</button>;
  return <a href={messageHref(c.head.device, manager, c.project, conversations)} aria-label={t.message(c.name, where)} title={c.task ?? undefined} onClick={closeDrawer} className={look}>{body}</a>;
}

/** The rows of one page under their device and project. Names are other devices': plain text only. */
function ReachPage({ rows, ...how }: { rows: readonly Reach[] } & Pick<Props, "canMention" | "conversations">) {
  const { visible, pager } = usePager(rows, REACH_PAGE);
  const of = new Map(visible.map((r) => [keyOf(r), r]));
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">
        {sections(visible.map((r) => r.choice), REACH_PAGE).map((d) => (
          <Group key={d.key} label={d.device} icon={Laptop} name={d.device} note={d.online ? undefined : SAY().offline(d.presence ?? "")} noteIcon={WifiOff}>
            {d.waiting && <p className="px-2 text-xs text-muted-foreground">{d.waiting}</p>}
            {d.projects.map((p, i) => (
              <div key={p.project} className="flex min-w-0 flex-col">
                {p.project && <p className={cn("flex min-w-0 px-2 pt-0.5 text-[11px] text-muted-foreground", (i > 0 || d.waiting) && "mt-1")}><ProjectName name={p.project} /></p>}
                <ul aria-label={p.project || d.device} className="flex min-w-0 flex-col">
                  {p.items.map((c) => <li key={c.handle} className="min-w-0"><ReachRow r={of.get(c.handle)!} {...how} /></li>)}
                </ul>
              </div>
            ))}
          </Group>
        ))}
      </div>
      <Pager {...pager} label={SAY().managers} />
    </>
  );
}

export function ReachList({ peers, own, now, ...how }: Props) {
  const box = useRef<HTMLElement>(null);
  const [q, setQ] = useState("");
  const all = [...own, ...reachRows(peers, now)];
  const rows = inKeyOrder(all, useStill(all.map(keyOf), () => box.current), keyOf);
  if (!rows.length) return null;
  const t = SAY();
  const query = rows.length > REACH_PAGE ? q.trim() : "";
  const found = new Set(filterChoices(rows.map((r) => r.choice), query));
  return (
    <section ref={box} aria-label={t.managers} className="flex min-w-0 flex-col gap-1">
      <PartHead icon={Bot}>{t.managers}</PartHead>
      {rows.length > REACH_PAGE && <Input type="search" aria-label={t.find} placeholder={t.find} value={q} onChange={(e) => setQ(e.target.value)} className="h-7 px-2 text-sm" />}
      {/* A new search starts at its first page. */}
      <ReachPage key={query} rows={rows.filter((r) => found.has(r.choice))} {...how} />
      {!found.size && <p role="status" className="text-xs text-muted-foreground">{t.none}</p>}
    </section>
  );
}
