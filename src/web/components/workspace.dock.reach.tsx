import { useRef, useState } from "react";
import { Laptop } from "lucide-react";
import { Face } from "@/components/inbox.list.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { Input } from "@/components/ui/input.tsx";
import { closeDrawer, mention, messageHref } from "@/components/workspace.dock.contacts.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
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

/** The heading of a part of the People card, as in "Coming up". */
export const PART = "text-sm font-semibold";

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

/** The strip over one group of a part: a computer (with `device`), or the contacts. `note` stands at the right end. */
export function GroupHead({ name, device = false, note }: { name: string; device?: boolean; note?: string }) {
  return (
    <p className="flex min-h-7 min-w-0 items-center gap-1.5 rounded-md bg-muted/60 px-2 text-xs font-medium">
      {device && <Laptop aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      <span title={name} className="min-w-0 truncate">{name}</span>
      {note && <span className="ml-auto flex-none font-normal text-muted-foreground">{note}</span>}
    </p>
  );
}

/** One manager; a click opens its chat (this computer), names it in the open message box, or without one starts a message. */
function ReachRow({ r, canMention, conversations }: { r: Reach } & Pick<Props, "canMention" | "conversations">) {
  const { choice: c, manager } = r;
  const t = SAY();
  const where = [c.project, r.chat ? r.chat.title : c.device, r.words].filter(Boolean).join(", ");
  const look = cn("flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-sm px-2 text-left text-xs hover:bg-accent/50 max-sm:min-h-11", FOCUS);
  const body = (
    <>
      <Face animal={c.animal} name={c.name} size={20} />
      <span className={cn("flex-none truncate font-medium", r.chat?.title ? "max-w-[40%]" : "max-w-full")}>{c.name}</span>
      {r.chat?.title && <span className="min-w-0 flex-1 truncate text-muted-foreground">{r.chat.title}</span>}
      <span className={cn("ml-auto flex min-w-0 items-center gap-1", r.chat?.title && "max-w-[45%] flex-none", r.mark ? MARK_TEXT[r.mark] : "text-muted-foreground")}>{r.mark && <StateMark mark={r.mark} />}<span className="truncate">{r.words}</span></span>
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
      {sections(visible.map((r) => r.choice), REACH_PAGE).map((d, i) => (
        <div key={d.key} role="group" aria-label={d.device} className={cn("flex min-w-0 flex-col gap-1", i > 0 && "mt-2")}>
          <GroupHead device name={d.device} note={d.online ? undefined : SAY().offline(d.presence ?? "")} />
          <div className="flex min-w-0 flex-col">
            {d.waiting && <p className="px-2 text-xs text-muted-foreground">{d.waiting}</p>}
            {d.projects.map((p) => (
              <div key={p.project} className="flex min-w-0 flex-col">
                {p.project && <p title={p.project} className="truncate px-2 pt-0.5 text-[11px] text-muted-foreground">{p.project}</p>}
                <ul aria-label={p.project || d.device} className="flex min-w-0 flex-col">
                  {p.items.map((c) => <li key={c.handle} className="min-w-0"><ReachRow r={of.get(c.handle)!} {...how} /></li>)}
                </ul>
              </div>
            ))}
          </div>
        </div>
      ))}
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
      <h3 className={PART}>{t.managers}</h3>
      {rows.length > REACH_PAGE && <Input type="search" aria-label={t.find} placeholder={t.find} value={q} onChange={(e) => setQ(e.target.value)} className="h-7 px-2 text-sm" />}
      {/* A new search starts at its first page. */}
      <ReachPage key={query} rows={rows.filter((r) => found.has(r.choice))} {...how} />
      {!found.size && <p role="status" className="text-xs text-muted-foreground">{t.none}</p>}
    </section>
  );
}
