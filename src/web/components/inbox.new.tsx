import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, Ban, Bot, Monitor, PenLine, Users, type LucideIcon } from "lucide-react";
import { Face } from "@/components/inbox.list.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { SearchField } from "@/components/search.field.tsx";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { NEW_SAY } from "@/lib/inbox.words.ts";
import { INVITE_HREF, type Conversation } from "@/lib/inbox.conversations.ts";
import { rowName } from "@/lib/inbox.view.ts";
import { contactLine, fetchPeers, managerName, openThread, presenceText, type PeerContact, type PeerProject, type PeersOverview } from "@/lib/peers.client.ts";
import { inboxPartHref } from "@/lib/shell.routes.ts";

const TITLE_MAX = 60;

/** Someone the owner can write to: a person, in their private chat, or one manager. */
export interface Target {
  key: string;
  name: string;
  /** Where they are and what they work on, or what to know before writing. */
  detail: string;
  animal: string | null;
  /** The device's name as the conversation list shows it. */
  device: string;
  /** Set for a person: the device their private chat goes to. */
  person?: string;
  /** Set for one manager: its name and project as the list shows them. */
  manager?: { name: string; project: string };
  /** The handle a new conversation with that manager goes to. */
  handle?: string;
  local: boolean;
}
export interface TargetGroup { label: "People" | "My devices" | "Their managers" | "My managers"; targets: Target[] }
export interface Unavailable { name: string; why: string }

/** The conversation with this manager that moved last, or undefined. */
export function newestWith(list: readonly Conversation[], t: Pick<Target, "device" | "manager" | "local">): Conversation | undefined {
  const matches = (c: Conversation) => c.kind === "thread" && (c.group === "local") === t.local
    && c.people.some((p) => p.device === t.device && p.name === t.manager?.name && p.project === t.manager.project);
  return [...list].filter(matches).sort((a, b) => (b.lastAt ?? -Infinity) - (a.lastAt ?? -Infinity))[0];
}

/** Managers of one device; `local`: of this computer, so its name needs no saying. */
const managerTargets = (device: string, projects: readonly PeerProject[], local: boolean): Target[] => projects.flatMap((p) => p.managers.map((m) => ({
  key: m.handle, name: managerName(m), detail: local ? p.project : `${p.project} · ${device}`, animal: m.animal ?? null, device, manager: { name: managerName(m), project: p.project }, handle: m.handle, local,
})));

/** Who to choose from: people first, always writable, then their managers, then the owner's own; and those who can't be written to, with the reason. */
export function newTargets(o: PeersOverview, now = Date.now()): { groups: TargetGroup[]; unavailable: Unavailable[] } {
  const sorted = [...o.contacts].sort((a, b) => a.name.localeCompare(b.name));
  const closed = (c: PeerContact) => c.blocked || c.state === "pending";
  const open = sorted.filter((c) => !closed(c));
  const friends = open.filter((c) => c.trust !== "mine");
  const mine = open.filter((c) => c.trust === "mine");
  const person = (c: PeerContact): Target => ({ key: c.deviceId, name: c.name, detail: contactLine(c) ?? presenceText(c, now), animal: null, device: c.name, person: c.deviceId, local: false });
  const managers = (c: PeerContact) => managerTargets(c.name, c.projects, false);
  const groups: TargetGroup[] = [
    { label: "People", targets: friends.map(person) },
    { label: "My devices", targets: mine.map(person) },
    { label: "Their managers", targets: friends.flatMap(managers) },
    { label: "My managers", targets: [...managerTargets(o.me.name, o.me.projects, true), ...mine.flatMap(managers)] },
  ];
  return { groups: groups.filter((g) => g.targets.length > 0), unavailable: sorted.filter(closed).map((c) => ({ name: c.name, why: contactLine(c)! })) };
}

/** The targets whose name, place or work holds `query`. */
export const searchTargets = (groups: readonly TargetGroup[], query: string): TargetGroup[] => {
  const q = query.trim().toLowerCase();
  return groups.map((g) => ({ ...g, targets: g.targets.filter((t) => `${t.name} ${t.detail} ${t.device}`.toLowerCase().includes(q)) })).filter((g) => g.targets.length > 0);
};

const HEADING = "flex items-center gap-1.5 bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase";
const GROUP_ICON: Record<TargetGroup["label"], LucideIcon> = { People: Users, "My devices": Monitor, "Their managers": Bot, "My managers": Bot };

/** The list to choose from: a person opens their private chat, a manager the newest conversation or a new one; "New topic" always starts one. */
export function Choices({ groups, unavailable, conversations, onPerson, onOpen, onCompose }: {
  groups: readonly TargetGroup[]; unavailable: readonly Unavailable[]; conversations: readonly Conversation[];
  onPerson: (device: string) => void; onOpen: (conversationId: string) => void; onCompose: (t: Target) => void;
}) {
  const say = NEW_SAY();
  return (
    <>
      {groups.map((g) => {
        const Icon = GROUP_ICON[g.label];
        return (
          <section key={g.label} aria-label={say.groups[g.label]}>
            <h3 className={HEADING}><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{say.groups[g.label]}</h3>
            <ul className="flex flex-col gap-1">
              {g.targets.map((t) => {
                const { person } = t;
                const open = person ? undefined : newestWith(conversations, t);
                return (
                  <li key={t.key} className="flex min-w-0 items-center gap-2 pr-2">
                    <button type="button" data-companion-row="" onClick={() => (person ? onPerson(person) : open ? onOpen(open.id) : onCompose(t))} title={open ? say.open(rowName(open)) : undefined}
                      className="focus-ring-inset flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent/50">
                      {person ? <PeopleFace chat={{ device: person, name: t.name, nickname: null }} size={36} /> : <Face animal={t.animal} name={t.name} />}
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-medium">{t.name}</span>
                        <span className={cn("text-xs text-muted-foreground", person ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate")}>{t.detail}</span>
                      </span>
                    </button>
                    {open && <Button type="button" size="sm" variant="ghost" className="min-h-11 shrink-0" aria-label={say.newTopicWith(t.name)} onClick={() => onCompose(t)}>{say.newTopic}</Button>}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {unavailable.length > 0 && (
        <section aria-label={say.cannot}>
          <h3 className={HEADING}><Ban aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{say.cannot}</h3>
          <ul className="flex flex-col gap-1">
            {unavailable.map((u) => (
              <li key={u.name} data-companion-row="" className="flex min-h-11 items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><span className="font-medium text-foreground">{u.name}</span> · {u.why}</span>
                <a href={inboxPartHref("/contacts")} aria-label={say.openPeopleFor(u.name)} className="focus-ring inline-flex min-h-11 shrink-0 items-center rounded-md px-2 text-sm text-foreground underline">{say.openPeople}</a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The first message of a new conversation with a manager; its first line becomes the title. */
function Compose({ target, handle, onSent }: { target: Target; handle: string; onSent: (threadId: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSent((await openThread(handle, body, body.split("\n")[0]!.slice(0, TITLE_MAX))).thread);
    } catch (err) {
      setError(COULDNT()(NEW_SAY().sendTo(target.name), err instanceof Error ? err.message : String(err)));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void send(e)} className="flex flex-col gap-3 p-3">
      <div className="flex min-w-0 items-center gap-3">
        <Face animal={target.animal} name={target.name} />
        <p className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]">{NEW_SAY().to} <span className="font-medium text-foreground">{target.name}</span><br />{target.detail}</p>
      </div>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <textarea autoFocus aria-label={NEW_SAY().messageTo(target.name)} placeholder={NEW_SAY().writeTo(target.name)} rows={4} value={text} onChange={(e) => setText(e.target.value)}
        className="focus-ring w-full resize-none rounded-md border bg-transparent px-3 py-2 text-base sm:text-sm" />
      <Button type="submit" className="min-h-11 self-end" disabled={busy || !text.trim()}>{busy ? NEW_SAY().sending : NEW_SAY().send}</Button>
    </form>
  );
}

interface Props {
  conversations: readonly Conversation[];
  /** A manager's handle chosen elsewhere (People): go straight to it. */
  handle?: string;
  /** Opens the private chat with the person behind this device. */
  onPerson: (device: string) => void;
  onOpen: (conversationId: string) => void;
  onClose: () => void;
}

const focusSearch = (el: HTMLInputElement | null): void => el?.focus();

/** The choices keep to a readable column; the room beside it is where the companion sits. */
const COLUMN = "mx-auto w-full max-w-xl";

/** New message: choose who. A person's chat opens at once; a manager's newest conversation opens or a first message is written. */
export function InboxNew({ conversations, handle, onPerson, onOpen, onClose }: Props) {
  const [overview, setOverview] = useState<PeersOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Target | null>(null);
  const load = useCallback(() => {
    setError(null);
    fetchPeers().then(setOverview, (e: unknown) => setError(COULDNT()(NEW_SAY().loadWho, e instanceof Error ? e.message : String(e))));
  }, []);
  useEffect(load, [load]);
  const all = overview ? newTargets(overview) : null;
  const target = chosen ?? (handle ? all?.groups.flatMap((g) => g.targets).find((t) => t.handle === handle) : undefined);
  const groups = all ? searchTargets(all.groups, query) : [];
  return (
    <>
      <div className="flex items-center gap-2 border-b px-2 py-1">
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => (chosen ? setChosen(null) : onClose())}><ArrowLeft aria-hidden />{NEW_SAY().back}</Button>
        <h2 className="flex items-center gap-1.5 text-sm font-semibold"><PenLine aria-hidden className="size-4 shrink-0 text-muted-foreground" />{NEW_SAY().newMessage}</h2>
      </div>
      {target?.handle ? <div className={cn(COLUMN, "min-h-0 flex-1 overflow-y-auto")}><Compose key={target.key} target={target} handle={target.handle} onSent={(id) => onOpen(`t:${id}`)} /></div> : (
        <>
          {/* SearchField clears on Esc; on an empty field Esc leaves New message. */}
          <div className={cn(COLUMN, "p-3")} onKeyDown={(e) => { if (e.key === "Escape" && !query) { e.preventDefault(); onClose(); } }}>
            <SearchField ref={focusSearch} label={NEW_SAY().search} value={query} onChange={setQuery} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto max-md:pb-20">
            <div className={COLUMN}>
              {error && <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={load}>{NEW_SAY().tryAgain}</Button></div>}
              {!all && !error && <p role="status" className="px-3 text-sm text-muted-foreground">{NEW_SAY().loading}</p>}
              {overview?.contacts.length === 0 && !query && (
                <p className="flex flex-wrap items-center gap-x-2 px-3 pb-2 text-sm text-muted-foreground">{NEW_SAY().noPeople}<a href={INVITE_HREF} className="focus-ring inline-flex min-h-11 items-center rounded-md text-foreground underline">{NEW_SAY().connect}</a></p>
              )}
              {all && <Choices groups={groups} unavailable={query ? [] : all.unavailable} conversations={conversations} onPerson={onPerson} onOpen={onOpen} onCompose={setChosen} />}
              {all && groups.length === 0 && query && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{NEW_SAY().nobody}</p>}
            </div>
          </div>
        </>
      )}
    </>
  );
}
