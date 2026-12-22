import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Face } from "@/components/inbox.list.tsx";
import { muteLine } from "@/components/messages.mute.tsx";
import { ConnectChoices, type AddKind } from "@/components/peers.add.menu.tsx";
import { LinkingRow, ManageButton } from "@/components/peers.contact.card.tsx";
import { ContactDetail } from "@/components/peers.contact.detail.tsx";
import { InviteSteps, JOIN_STEPS, JoinPanel, Steps, type MadeInvite } from "@/components/peers.invite.tsx";
import { PendingInvites } from "@/components/peers.invite.list.tsx";
import { MeDetail } from "@/components/peers.me.detail.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import {
  acceptDevice, cancelInvite, fetchPeers, fetchThreads, groupContacts, mainManager, makeInvite, managerName, PHONE_MANAGE_HINT, presenceText, refreshDirectories, splitInvites, unlinkDevice,
  type PeerContact, type PeerProject, type PeersOverview, type PeerThread,
} from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";

// The People panel of the Inbox: requests, friends, the owner's devices, open invites and this computer, and the guided way to
// connect one more. Names come from other devices: plain text only.

/** The list is read again this often; faster while a new link is being made. */
const PEOPLE_POLL_MS = 15_000;
const CONNECT_POLL_MS = 3_000;
export const TALK_ONLY_HINT = "They can only talk. Nothing runs on your computer unless you say Yes.";

export const DIRECT_ON_LINE = "Messages go straight to your managers; they start no work";
export const DIRECT_OFF_LINE = "Their messages wait for you";

/** A conversation to continue, or a manager to start one with. */
export interface WriteTarget { threadId?: string; handle?: string }

/** The newest conversation with this device, else a new one with its main manager (mainManager); null with nobody to write to. */
export function writeTarget(c: PeerContact, threads: readonly PeerThread[]): WriteTarget | null {
  const newest = threads.filter((t) => t.kind !== "local" && t.people?.some((p) => p.device === c.name))
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))[0];
  if (newest) return { threadId: newest.id };
  const to = mainManager(c.projects);
  return to ? { handle: to.handle } : null;
}

/** What this person may do here, in plain words. */
export function mayText(c: PeerContact): string {
  if (c.blocked) return "Blocked";
  if (c.state === "pending") return "Waits for your Accept";
  if (c.direct !== undefined) return c.direct ? DIRECT_ON_LINE : DIRECT_OFF_LINE;
  if (c.trust !== "mine") return "They can only talk";
  return c.perms.call ? "Your device: may message your managers" : "Your device: chat only";
}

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
  onCancelInvite: (id: string) => void;
  onConnect: (kind: AddKind) => void;
}

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-1">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
    <ul className="flex flex-col divide-y rounded-lg border">{children}</ul>
  </section>
);

/** Managers named under a person; the rest are counted. */
const MANAGERS_SHOWN = 4;

/** One person: the face the list shows for them, name, state, and under it the managers there. */
function Person({ name, line, hint, projects = [], children }: { name: string; line: string; hint?: string; projects?: readonly PeerProject[]; children: ReactNode }) {
  const managers = projects.flatMap((p) => p.managers.map((m) => ({ m, project: p.project })));
  return (
    <li data-companion-row="" className="flex min-h-11 flex-wrap items-center gap-3 px-3 py-2 text-sm">
      <Face animal={mainManager(projects)?.animal} name={name} />
      <span className="flex min-w-0 flex-1 basis-40 flex-col">
        <span className="truncate font-medium" title={name}>{name}</span>
        <span className="text-xs text-muted-foreground" title={hint}>{line}</span>
        {managers.length > 0 && (
          <span className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground" aria-label={`Managers of ${name}`} role="group">
            {managers.slice(0, MANAGERS_SHOWN).map(({ m, project }) => <span key={m.handle} className="max-w-full truncate"><span className="text-foreground">{managerName(m)}</span> in {project}</span>)}
            {managers.length > MANAGERS_SHOWN && <span>+{managers.length - MANAGERS_SHOWN} more</span>}
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-wrap gap-2">{children}</span>
    </li>
  );
}

/** The panel's list. A plain view: every change is a callback. */
export function PeopleList({ data, threads, now, manageHint, links, onWrite, onDetails, onAccept, onDecline, onCancelInvite, onConnect }: PeopleListProps) {
  const { mine, friends, requests } = groupContacts(data.contacts);
  const firstRun = data.contacts.length === 0 && data.linking.length === 0 && splitInvites(data.invites).friends.length === 0;
  const person = (c: PeerContact) => {
    const to = c.blocked ? null : writeTarget(c, threads);
    const line = [presenceText(c, now), mayText(c), muteLine(c.mutedUntil, now)].filter(Boolean).join(" · ");
    return (
      <Person key={c.deviceId} name={c.name} line={line} hint={c.trust === "mine" ? undefined : TALK_ONLY_HINT} projects={c.projects}>
        <Button size="sm" className="min-h-11" aria-label={`Write to ${c.name}`} disabled={!to} title={to ? undefined : c.blocked ? "Blocked" : "No managers listed yet"}
          onClick={() => to && onWrite(to)}>Write</Button>
        <Button size="sm" variant="outline" className="min-h-11" aria-label={`Details of ${c.name}`} onClick={() => onDetails(c.deviceId)}>Details</Button>
      </Person>
    );
  };
  return (
    <div className="flex flex-col gap-5">
      {firstRun && (
        <div className="flex flex-col gap-2 rounded-lg border p-4">
          <h3 className="text-sm font-semibold">Talk with a friend's computer</h3>
          <p className="text-sm text-muted-foreground">Send them a code. Once they join, you can message each other.</p>
        </div>
      )}
      <ConnectChoices onPick={onConnect} manageHint={manageHint} />
      {requests.length > 0 && (
        <Group title="Requests">
          {requests.map((c) => (
            <Person key={c.deviceId} name={c.name} line="Wants to link">
              <ManageButton size="sm" className="min-h-11" hint={manageHint} aria-label={`Accept ${c.name}`} onClick={() => onAccept(c.deviceId)}>Accept</ManageButton>
              <ManageButton size="sm" variant="outline" className="min-h-11" hint={manageHint} aria-label={`Decline ${c.name}`} onClick={() => onDecline(c.deviceId)}>Decline</ManageButton>
              <Button size="sm" variant="ghost" className="min-h-11" aria-label={`Details of ${c.name}`} onClick={() => onDetails(c.deviceId)}>Details</Button>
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
        <Person name={data.me.name} line={`#${data.me.tag} · its name and what others see`} projects={data.me.projects}>
          <Button size="sm" variant="outline" className="min-h-11" aria-label="Details of this computer" onClick={() => onDetails("me")}>Details</Button>
        </Person>
      </Group>
    </div>
  );
}

type View = AddKind | "choose" | null;
const NOTE = "rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground";

interface PanelProps {
  onClose: () => void;
  /** Leaves the panel for that conversation. */
  onWrite: (t: WriteTarget) => void;
  /** Opens the form for a code, filled with this one ("" leaves it empty). */
  join?: string;
  /** Opens the ways to connect. */
  add?: boolean;
  /** `join` or `add` was taken: the address drops them, so reload and Back don't open the form again. */
  onUsed: () => void;
}

/** The People side panel (full screen on a phone). */
export function InboxPeople({ onClose, onWrite, join, add, onUsed }: PanelProps) {
  const [code, setCode] = useState(join?.trim() ?? "");
  const [view, setView] = useState<View>(join !== undefined ? "join" : add ? "choose" : null);
  const [data, setData] = useState<PeersOverview | null>(null);
  const [threads, setThreads] = useState<PeerThread[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [made, setMade] = useState<MadeInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [links, setLinks] = useState<ReadonlyMap<number, string>>(new Map());
  const [joined, setJoined] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const place = useDashboardPlace();
  // A paired phone reads and chats, but the server refuses the changes to who is linked.
  const manageHint = place.local === false && !place.tunnel ? PHONE_MANAGE_HINT : undefined;

  useEffect(() => {
    if (join === undefined && !add) return;
    if (join !== undefined) { setCode(join.trim()); setView("join"); } else setView("choose");
    onUsed();
  }, [join, add]); // eslint-disable-line react-hooks/exhaustive-deps -- once per address, whatever the callback's identity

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
    setCopied(false);
    setLinks((l) => new Map(l).set(m.expiresAt, m.link));
  });
  const connect = (kind: AddKind) => {
    setMade(null);
    setJoined(null);
    setView(kind);
    if (kind !== "join") invite(kind === "mine");
  };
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
  // The device this visit just linked: from the invite's side, or by the name the join answered with.
  const linked = made
    ? data?.contacts.find((c) => !made.known.includes(c.deviceId) && c.state === "active")
    : joined ? data?.contacts.find((c) => c.name === joined) : undefined;
  const target = linked ? writeTarget(linked, threads) : null;
  const hello = target ? () => onWrite(target) : undefined;
  // A newly linked device has not been asked for its managers yet.
  const unlisted = linked && linked.projects.length === 0 ? linked.deviceId : null;
  useEffect(() => { if (unlisted) askDevices(); }, [unlisted]);
  const waiting = (text: string) => <p role="status" className="text-sm text-muted-foreground">{text}</p>;

  return (
    <>
      <SidePanel open title="People" description="Friends, your devices and this computer." onClose={onClose}>
        <div data-companion-clear="" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
          {refused ? <RemoteOnly what="People" /> : <>
            {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></div>}
            {note && <p role="status" className={NOTE}>{note}</p>}
            {view && <Button size="sm" variant="ghost" className="min-h-11 self-start" onClick={() => setView(null)}>Back to people</Button>}
            {view && manageHint && <p role="status" className={NOTE}>To connect a computer, open this page on your computer. {PHONE_MANAGE_HINT}</p>}
            {view === "choose" && !manageHint && <ConnectChoices onPick={connect} />}
            {(view === "friend" || view === "mine") && !manageHint && (made
              ? <InviteSteps made={made} contacts={data?.contacts ?? []} copied={copied} now={Date.now()} onCopy={() => setCopied(true)} onRenew={() => invite(made.mine)}
                  onAccept={(d) => void run("accept this device", () => acceptDevice(d))} onHello={hello} />
              : busy ? waiting("Making a code…")
                : <Button size="sm" className="min-h-11 self-start" onClick={() => invite(view === "mine")}>Make a code</Button>)}
            {view === "join" && !manageHint && <>
              <Steps steps={JOIN_STEPS} live={joined ? 3 : 2} />
              {joined ? (
                <div role="status" className="flex flex-col items-start gap-2 text-sm">
                  <span className="break-all">Linked with {joined}. A friend still has to accept you on their computer.</span>
                  {hello ? <Button size="sm" className="min-h-11" onClick={hello}>Say hello</Button> : waiting("Waiting for its list of managers…")}
                </div>
              ) : <JoinPanel key={code} initial={code} onClose={() => setView(null)} onJoined={(name) => { setJoined(name); void load(); }} />}
            </>}
            {!view && !data && !error && waiting("Loading people…")}
            {!view && data && <>
              <PeopleList data={data} threads={threads} now={Date.now()} manageHint={manageHint} links={links} onWrite={onWrite} onDetails={details} onConnect={(k) => { setCode(""); connect(k); }}
                onAccept={(d) => void run("accept this device", () => acceptDevice(d))} onDecline={(d) => void run("decline this device", () => unlinkDevice(d))}
                onCancelInvite={(id) => void run("cancel this invite", () => cancelInvite(id))} />
              {data.contacts.length > 0 && <Button size="sm" variant="ghost" className="min-h-11 self-start" disabled={busy} onClick={askDevices}>Refresh their managers</Button>}
            </>}
          </>}
        </div>
      </SidePanel>
      {/* Siblings of the panel, not children: Esc in a detail closes the detail only. */}
      {selected === "me" && data && <MeDetail me={data.me} manageHint={manageHint} run={run} onCall={(m) => onWrite({ handle: m.handle })} onClose={closeDetails} />}
      {contact && data && (
        <ContactDetail contact={contact} myProjects={data.me.projects.map((p) => p.project)} hidden={data.me.hidden} now={Date.now()}
          manageHint={manageHint} run={run} onCall={(m) => onWrite({ handle: m.handle })} onClose={closeDetails} />
      )}
    </>
  );
}
