import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Laptop, Monitor, Sparkles, Users, type LucideIcon } from "lucide-react";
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
import { COULDNT } from "@/lib/error.copy.ts";
import { useHeld } from "@/lib/held.use.ts";
import { PEOPLE_SAY } from "@/lib/inbox.words.ts";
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
export const DIRECT_OFF_LINE = PEOPLE_SAY("en").directOff;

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
  [c.heard !== false && presenceText(c, now), c.trust !== "mine" && c.direct === false && PEOPLE_SAY().directOff,muteLine(c.mutedUntil, now)].filter(Boolean).join(" · ");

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

const Group = ({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1">
    <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{title}</h3>
    <ul className="flex flex-col gap-1 rounded-lg bg-card">{children}</ul>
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
    <div role="group" aria-label={PEOPLE_SAY().managersOf(of)} className="flex min-w-0 basis-full flex-wrap gap-1.5 sm:pl-12">
      {shown.map(({ m, project }) => (
        <Button key={m.handle} type="button" size="sm" variant="outline" className="max-w-full min-w-0 shrink gap-1.5 rounded-full px-2 font-normal" aria-label={PEOPLE_SAY().writeManager(managerName(m), project)} onClick={() => onPick(m, project)}>
          <Face animal={m.animal} name={managerName(m)} size={20} />
          <span className="min-w-0 truncate">{managerName(m)} <span className="text-muted-foreground">{project}</span></span>
        </Button>
      ))}
      {shown.length < managers.length && <Button type="button" size="sm" variant="ghost" className="text-muted-foreground" aria-expanded={false} onClick={() => setAll(true)}>{PEOPLE_SAY().more(managers.length - shown.length)}</Button>}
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

const NOTE = "rounded-md bg-muted/40 px-3 py-2 text-sm text-muted-foreground";

/** The panel's list. A plain view: every change is a callback. */
export function PeopleList({ data, threads, now, manageHint, links, onWrite, onDetails, onAccept, onDecline, onUnblock, onCancelInvite, onConnect }: PeopleListProps) {
  const { mine, friends, requests } = groupContacts(data.contacts);
  const firstRun = data.contacts.length === 0 && data.linking.length === 0 && splitInvites(data.invites).friends.length === 0;
  const face = (c: PeerContact) => <PeopleFace chat={{ device: c.deviceId, name: c.name, nickname: null }} size={36} />;
  const t = PEOPLE_SAY();
  const details = (c: PeerContact) => <Button size="sm" variant="ghost" className="min-h-11" aria-label={t.detailsOf(c.name)} onClick={() => onDetails(c.deviceId)}>{t.details}</Button>;
  const person = (c: PeerContact) => (
    <Person key={c.deviceId} face={face(c)} name={c.name} line={c.blocked ? undefined : personLine(c, now)} note={contactLine(c)}
      managers={!c.blocked && <Managers of={c.name} projects={c.projects} onPick={(m, project) => onWrite(managerTarget(c.name, project, m, threads))} />}>
      {c.blocked ? <Button size="sm" variant="outline" className="min-h-11" aria-label={t.unblockName(c.name)} onClick={() => onUnblock(c.deviceId)}>{t.unblock}</Button>
        : <Button size="sm" className="min-h-11" aria-label={t.writeName(c.name)} onClick={() => onWrite({ device: c.deviceId })}>{t.write}</Button>}
      {details(c)}
    </Person>
  );
  return (
    <div className="flex flex-col gap-5">
      {firstRun && <p className="text-sm text-muted-foreground">{t.firstRun}</p>}
      <ConnectChoices onPick={onConnect} phone={manageHint !== undefined} />
      {manageHint && <p className={NOTE}>{manageHint}</p>}
      {requests.length > 0 && (
        <Group title={t.justJoined} icon={Sparkles}>
          {requests.map((c) => (
            <Person key={c.deviceId} face={face(c)} name={c.name} note={contactLine(c)}>
              <ManageButton size="sm" className="min-h-11" hint={manageHint} aria-label={t.acceptName(c.name)} onClick={() => onAccept(c.deviceId)}>{t.accept}</ManageButton>
              <ManageButton size="sm" variant="outline" className="min-h-11" hint={manageHint} aria-label={t.declineName(c.name)} onClick={() => onDecline(c.deviceId)}>{t.decline}</ManageButton>
              {details(c)}
            </Person>
          ))}
        </Group>
      )}
      {friends.length > 0 && <Group title={t.friends} icon={Users}>{friends.map(person)}</Group>}
      {(mine.length > 0 || data.linking.length > 0) && (
        <Group title={t.myDevices} icon={Monitor}>
          {mine.map(person)}
          {data.linking.map((l) => <LinkingRow key={l.node} linking={l} />)}
        </Group>
      )}
      <PendingInvites invites={data.invites} links={links} onCancel={onCancelInvite} />
      <Group title={t.thisComputer} icon={Laptop}>
        <Person face={<Face animal={mainManager(data.me.projects)?.animal} name={data.me.name} />} name={data.me.name} line={t.tagLine(data.me.tag)}>
          <Button size="sm" variant="ghost" className="min-h-11" aria-label={t.detailsMe} onClick={() => onDetails("me")}>{t.details}</Button>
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
  const { data = null, hold: holdData } = useHeld<PeersOverview>("page:inbox.peers");
  const { data: threads = [], hold: holdThreads } = useHeld<PeerThread[]>("page:inbox.threads");
  const [selected, setSelected] = useState<string | null>(null);
  const [made, setMade] = useState<MadeInvite | null>(null);
  const [links, setLinks] = useState<ReadonlyMap<number, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const place = useDashboardPlace();
  // A paired phone invites friends and blocks; the server refuses the other changes to who is linked.
  const manageHint = phoneHint(place);

  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else setError(COULDNT()(what, e instanceof Error ? e.message : String(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      const [overview, list] = await Promise.all([fetchPeers(), fetchThreads()]);
      holdData(overview), holdThreads(list.threads);
      setError(null);
    } catch (e) {
      failed(PEOPLE_SAY().load, e);
    }
  }, [failed, holdData, holdThreads]);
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
  const invite = (mine: boolean) => void run(PEOPLE_SAY().invite,async () => {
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
  useEffect(() => {
    if (!add) return;
    connect("friend");
    onUsed();
  }, [add]); // eslint-disable-line react-hooks/exhaustive-deps -- once per address

  // They joined with the code on screen: their chat opens by itself.
  const joined = made && data ? joinedWith(made, data.contacts) : null;
  const ready = joined?.state === "active" ? joined.deviceId : null;
  useEffect(() => { if (ready) onWrite({ device: ready }); }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps -- once per device

  const askDevices = () => void run(PEOPLE_SAY().ask, async () => {
    const { stale } = await refreshDirectories();
    setNote(stale.length ? PEOPLE_SAY().stale(stale.length) : null);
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

  const t = PEOPLE_SAY();
  return (
    <>
      <SidePanel open title={t.people} description={t.description} onClose={onClose}>
        <div data-companion-clear="" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
          {refused ? <RemoteOnly what={t.people} /> : <>
            {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={() => void load()}>{t.tryAgain}</Button></div>}
            {note && <p role="status" className={NOTE}>{note}</p>}
            {view && <Button size="sm" variant="ghost" className="min-h-11 self-start" onClick={() => connect(null)}>{t.back}</Button>}
            {view === "join" && manageHint && <p role="status" className={NOTE}>{t.useCode}</p>}
            {(view === "friend" || view === "mine") && (made
              ? <InvitePanel made={made} contacts={data?.contacts ?? []} now={Date.now()} onRenew={() => invite(made.mine)} onAccept={(d) => void run(t.accepting, () => acceptDevice(d))} />
              : error && !busy ? <Button size="sm" className="min-h-11 self-start" onClick={() => invite(view === "mine")}>{t.makeCode}</Button>
                : waiting(t.making))}
            {view === "join" && !manageHint && <JoinPanel key={code} initial={code} onJoined={(c) => onWrite({ device: c.deviceId })} />}
            {!view && !data && !error && waiting(t.loading)}
            {!view && data && <>
              <PeopleList data={data} threads={threads} now={Date.now()} manageHint={manageHint} links={links} onWrite={onWrite} onDetails={details} onConnect={(k) => { setCode(""); connect(k); }}
                onAccept={(d) => void run(t.accepting, () => acceptDevice(d))} onDecline={(d) => void run(t.declining, () => unlinkDevice(d))}
                onUnblock={(d) => void run(t.unblocking, () => setBlocked(d, false))} onCancelInvite={(id) => void run(t.cancelling, () => cancelInvite(id))} />
              {data.contacts.length > 0 && <Button size="sm" variant="ghost" className="min-h-11 self-start" busy={busy && "web"} onClick={askDevices}>{busy ? t.asking : t.refresh}</Button>}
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
