import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Face } from "@/components/inbox.list.tsx";
import { muteLine } from "@/components/messages.mute.tsx";
import { ConnectChoices, type AddKind } from "@/components/peers.add.menu.tsx";
import { LinkingRow, ManageButton } from "@/components/peers.contact.card.tsx";
import { ContactDetail } from "@/components/peers.contact.detail.tsx";
import { InvitePanel, joinedWith, JoinPanel, type MadeInvite } from "@/components/peers.invite.tsx";
import { PendingInvites } from "@/components/peers.invite.list.tsx";
import { MeDetail } from "@/components/peers.me.detail.tsx";
import { PeopleFace } from "@/components/people.list.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import {
  acceptDevice, cancelInvite, contactLine, fetchPeers, fetchThreads, groupContacts, mainManager, makeInvite, managerName, phoneHint, presenceText, refreshDirectories, setBlocked, splitInvites, unlinkDevice,
  type PeerContact, type PeerManager, type PeerProject, type PeersOverview, type PeerThread,
} from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { onPeerDirectory } from "@/lib/use.managers.ts";

// The People panel of the Inbox: who just joined, friends, the owner's devices, open invites and this computer, and the way to
// connect one more. Names come from other devices: plain text only.

/** The list is read again this often; faster while a new link is being made. */
const PEOPLE_POLL_MS = 15_000;
const CONNECT_POLL_MS = 3_000;
export const DIRECT_OFF_LINE = "What they write to your managers waits for you";

/** Where a message goes: the private chat with a person (`device`), a conversation with a manager, or a new one with it. */
export interface WriteTarget { device?: string; threadId?: string; handle?: string }

/** The newest conversation with this manager, else a new one. `device`: its name, as the conversations carry it. */
export function managerTarget(device: string, project: string, m: PeerManager, threads: readonly PeerThread[]): WriteTarget {
  const name = managerName(m);
  const newest = threads.filter((t) => t.people?.some((p) => p.device === device && p.name === name && p.project === project))
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0];
  return newest ? { threadId: newest.id } : { handle: m.handle };
}

/** Under a linked person's name: whether they are there, and only what is out of the ordinary. */
export const personLine = (c: PeerContact, now: number): string =>
  [c.heard !== false && presenceText(c, now), c.trust !== "mine" && c.direct === false && DIRECT_OFF_LINE, muteLine(c.mutedUntil, now)].filter(Boolean).join(" · ");

export interface PeopleListProps {
  data: PeersOverview;
  threads: readonly PeerThread[];
  now: number;
  manageHint?: string;
  links: ReadonlyMap<number, string>;
  onWrite: (t: WriteTarget) => void;
  onDetails: (device: string) => void;
  onAccept: (device: string) => void;
  onDecline: (device: string) => void;
  onUnblock: (device: string) => void;
  onCancelInvite: (id: string) => void;
  onConnect: (kind: AddKind) => void;
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
    <ul className="flex flex-col divide-y rounded-lg border">{children}</ul>
  </section>
);

/** Managers named under a person; the rest come with "N more". */
const MANAGERS_SHOWN = 4;

/** Their managers, the second choice after the person: each a small button with its face and name. */
function Managers({ of, projects, onPick }: { of: string; projects: readonly PeerProject[]; onPick: (m: PeerManager, project: string) => void }) {
  const [all, setAll] = useState(false);
  const managers = projects.flatMap((p) => p.managers.map((m) => ({ m, project: p.project })));
  if (!managers.length) return null;
  const shown = all ? managers : managers.slice(0, MANAGERS_SHOWN);
  return (
    <div role="group" aria-label={`Managers of ${of}`} className="flex min-w-0 basis-full flex-wrap gap-1.5 sm:pl-12">
      {shown.map(({ m, project }) => (
        <Button key={m.handle} type="button" size="sm" variant="outline" className="max-w-full min-w-0 shrink gap-1.5 rounded-full px-2 font-normal" aria-label={`Write to ${managerName(m)}, manager in ${project}`} onClick={() => onPick(m, project)}>
          <Face animal={m.animal} name={managerName(m)} size={20} />
          <span className="min-w-0 truncate">{managerName(m)} <span className="text-muted-foreground">{project}</span></span>
        </Button>
      ))}
      {shown.length < managers.length && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" aria-expanded={false} onClick={() => setAll(true)}>{managers.length - shown.length} more</Button>}
    </div>
  );
}

/** One person: face, name, how things stand, what to do, and under it (`managers`) theirs. */
function Person({ face, name, line, note, managers, children }: { face: ReactNode; name: string; line?: string; note?: string | null; managers?: ReactNode; children: ReactNode }) {
  return (
    <li data-companion-row="" className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-sm">
      {face}
      <span className="flex min-w-0 flex-1 basis-32 flex-col">
        <span className="truncate font-medium" title={name}>{name}</span>
        {line && <span className="text-xs text-muted-foreground">{line}</span>}
        {note && <span className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{note}</span>}
      </span>
      <span className="flex shrink-0 flex-wrap gap-2">{children}</span>
      {managers}
    </li>
  );
}

const NOTE = "rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground";

/** The panel's list. A plain view: every change is a callback. */
export function PeopleList({ data, threads, now, manageHint, links, onWrite, onDetails, onAccept, onDecline, onUnblock, onCancelInvite, onConnect }: PeopleListProps) {
  const { mine, friends, requests } = groupContacts(data.contacts);
  const firstRun = data.contacts.length === 0 && data.linking.length === 0 && splitInvites(data.invites).friends.length === 0;
  const face = (c: PeerContact) => <PeopleFace chat={{ device: c.deviceId, name: c.name, nickname: null }} size={36} />;
  const details = (c: PeerContact) => <Button size="sm" variant="ghost" className="min-h-11" aria-label={`Details of ${c.name}`} onClick={() => onDetails(c.deviceId)}>Details</Button>;
  const person = (c: PeerContact) => (
    <Person key={c.deviceId} face={face(c)} name={c.name} line={c.blocked ? undefined : personLine(c, now)} note={contactLine(c)}
      managers={!c.blocked && <Managers of={c.name} projects={c.projects} onPick={(m, project) => onWrite(managerTarget(c.name, project, m, threads))} />}>
      {c.blocked ? <ManageButton size="sm" variant="outline" className="min-h-11" hint={manageHint} aria-label={`Unblock ${c.name}`} onClick={() => onUnblock(c.deviceId)}>Unblock</ManageButton>
        : <Button size="sm" className="min-h-11" aria-label={`Write to ${c.name}`} onClick={() => onWrite({ device: c.deviceId })}>Write</Button>}
      {details(c)}
    </Person>
  );
  return (
    <div className="flex flex-col gap-5">
      {firstRun && <p className="text-sm text-muted-foreground">Send someone a code. Once they join, you can write to each other.</p>}
      <ConnectChoices onPick={onConnect} manageHint={manageHint} />
      {manageHint && <p className={NOTE}>{manageHint}</p>}
      {requests.length > 0 && (
        <Group title="Just joined">
          {requests.map((c) => (
            <Person key={c.deviceId} face={face(c)} name={c.name} note={contactLine(c)}>
              <ManageButton size="sm" className="min-h-11" hint={manageHint} aria-label={`Accept ${c.name}`} onClick={() => onAccept(c.deviceId)}>Accept</ManageButton>
              <ManageButton size="sm" variant="outline" className="min-h-11" hint={manageHint} aria-label={`Decline ${c.name}`} onClick={() => onDecline(c.deviceId)}>Decline</ManageButton>
              {details(c)}
            </Person>
          ))}
        </Group>
      )}
      {friends.length > 0 && <Group title="Friends">{friends.map(person)}</Group>}
      {(mine.length > 0 || data.linking.length > 0) && (
        <Group title="My devices">
          {mine.map(person)}
          {data.linking.map((l) => <LinkingRow key={l.node} linking={l} />)}
        </Group>
      )}
      <PendingInvites invites={data.invites} links={links} manageHint={manageHint} onCancel={onCancelInvite} />
      <Group title="This computer">
        <Person face={<Face animal={mainManager(data.me.projects)?.animal} name={data.me.name} />} name={data.me.name} line={`#${data.me.tag} · its name and what others see`}>
          <Button size="sm" variant="ghost" className="min-h-11" aria-label="Details of this computer" onClick={() => onDetails("me")}>Details</Button>
        </Person>
      </Group>
    </div>
  );
}

interface PanelProps {
  onClose: () => void;
  /** Leaves the panel for that chat or conversation. */
  onWrite: (t: WriteTarget) => void;
  /** Opens the box for a code, filled with this one ("" leaves it empty). */
  join?: string;
  /** Makes an invite right away. */
  add?: boolean;
  /** `join` or `add` was taken: the address drops them, so reload and Back don't open the form again. */
  onUsed: () => void;
}

/** The People side panel (full screen on a phone). */
export function InboxPeople({ onClose, onWrite, join, add, onUsed }: PanelProps) {
  const [code, setCode] = useState(join?.trim() ?? "");
  const [view, setView] = useState<AddKind | null>(join !== undefined ? "join" : add ? "friend" : null);
  const [data, setData] = useState<PeersOverview | null>(null);
  const [threads, setThreads] = useState<PeerThread[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [made, setMade] = useState<MadeInvite | null>(null);
  const [links, setLinks] = useState<ReadonlyMap<number, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const place = useDashboardPlace();
  // A paired phone reads and chats, but the server refuses the changes to who is linked.
  const manageHint = phoneHint(place);

  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else setError(couldnt(what, e instanceof Error ? e.message : String(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      const [overview, list] = await Promise.all([fetchPeers(), fetchThreads()]);
      setData(overview);
      setThreads(list.threads);
      setError(null);
    } catch (e) {
      failed("load people", e);
    }
  }, [failed]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => startVisiblePoll(load, view ? CONNECT_POLL_MS : PEOPLE_POLL_MS), [load, view]);
  useEffect(() => onPeerDirectory(() => void load()), [load]);

  const run = async (what: string, fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      failed(what, e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const invite = (mine: boolean) => void run("make an invite", async () => {
    // Read the linked devices first, so the one that uses this code is recognised as new.
    const known = (await fetchPeers()).contacts.map((c) => c.deviceId);
    const m = await makeInvite(mine);
    setMade({ ...m, mine, known });
    setLinks((l) => new Map(l).set(m.expiresAt, m.link));
  });
  const connect = (kind: AddKind | null) => {
    setMade(null);
    setError(null);
    setView(kind);
    if (kind === "friend" || kind === "mine") invite(kind === "mine");
  };

  useEffect(() => {
    if (join === undefined) return;
    setCode(join.trim());
    setView("join");
    onUsed();
  }, [join]); // eslint-disable-line react-hooks/exhaustive-deps -- once per address, whatever the callback's identity
  // Only once it is known that this is no paired phone, which may not invite.
  useEffect(() => {
    if (!add || place.local === null) return;
    if (manageHint) setView("friend"); else connect("friend");
    onUsed();
  }, [add, place.local]); // eslint-disable-line react-hooks/exhaustive-deps -- once per address

  // They joined with the code on screen: their chat opens by itself.
  const joined = made && data ? joinedWith(made, data.contacts) : null;
  const ready = joined?.state === "active" ? joined.deviceId : null;
  useEffect(() => { if (ready) onWrite({ device: ready }); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps -- once per device

  const askDevices = () => void run("ask the devices", async () => {
    const { stale } = await refreshDirectories();
    setNote(stale.length ? `${stale.length} device(s) did not answer: they may be offline.` : null);
  });
  const details = (device: string) => {
    opener.current = document.activeElement as HTMLElement | null;
    setSelected(device);
  };
  const closeDetails = () => {
    setSelected(null);
    queueMicrotask(() => opener.current?.focus()); // the detail dialog is removed, not closed, so focus is handed back here
  };
  const contact = data?.contacts.find((c) => c.deviceId === selected) ?? null;
  const callManager = (device: string, projects: readonly PeerProject[]) => (m: PeerManager) =>
    onWrite(managerTarget(device, projects.find((p) => p.managers.some((x) => x.handle === m.handle))?.project ?? "", m, threads));
  const waiting = (text: string) => <p role="status" className="text-sm text-muted-foreground">{text}</p>;

  return (
    <>
      <SidePanel open title="People" description="Friends, your devices and this computer." onClose={onClose}>
        <div data-companion-clear="" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
          {refused ? <RemoteOnly what="People" /> : <>
            {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></div>}
            {note && <p role="status" className={NOTE}>{note}</p>}
            {view && <Button size="sm" variant="ghost" className="min-h-11 self-start" onClick={() => connect(null)}>Back to people</Button>}
            {view && manageHint && <p role="status" className={NOTE}>To connect a computer, open this page on your computer. {manageHint}</p>}
            {(view === "friend" || view === "mine") && !manageHint && (made
              ? <InvitePanel made={made} contacts={data?.contacts ?? []} now={Date.now()} onRenew={() => invite(made.mine)} onAccept={(d) => void run("accept this device", () => acceptDevice(d))} />
              : error && !busy ? <Button size="sm" className="min-h-11 self-start" onClick={() => invite(view === "mine")}>Make a code</Button>
                : waiting("Making a code…"))}
            {view === "join" && !manageHint && <JoinPanel key={code} initial={code} onJoined={(c) => onWrite({ device: c.deviceId })} />}
            {!view && !data && !error && waiting("Loading people…")}
            {!view && data && <>
              <PeopleList data={data} threads={threads} now={Date.now()} manageHint={manageHint} links={links} onWrite={onWrite} onDetails={details} onConnect={(k) => { setCode(""); connect(k); }}
                onAccept={(d) => void run("accept this device", () => acceptDevice(d))} onDecline={(d) => void run("decline this device", () => unlinkDevice(d))}
                onUnblock={(d) => void run("unblock this device", () => setBlocked(d, false))} onCancelInvite={(id) => void run("cancel this invite", () => cancelInvite(id))} />
              {data.contacts.length > 0 && <Button size="sm" variant="ghost" className="min-h-11 self-start" disabled={busy} onClick={askDevices}>{busy ? "Asking them…" : "Refresh their managers"}</Button>}
            </>}
          </>}
        </div>
      </SidePanel>
      {/* Siblings of the panel, not children: Esc in a detail closes the detail only. */}
      {selected === "me" && data && <MeDetail me={data.me} manageHint={manageHint} run={run} onCall={callManager(data.me.name, data.me.projects)} onClose={closeDetails} />}
      {contact && data && (
        <ContactDetail contact={contact} myProjects={data.me.projects.map((p) => p.project)} hidden={data.me.hidden} now={Date.now()}
          manageHint={manageHint} run={run} onCall={callManager(contact.name, contact.projects)} onClose={closeDetails} />
      )}
    </>
  );
}
