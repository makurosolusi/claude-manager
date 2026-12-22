import { useCallback, useEffect, useState } from "react";
import { PageHeader } from "@/components/page.header.tsx";
import { AddDeviceChoices, AddDeviceMenu, type AddKind } from "@/components/peers.add.menu.tsx";
import { NewThread, ThreadView } from "@/components/peers.chat.tsx";
import { ContactDetail } from "@/components/peers.contact.detail.tsx";
import { ConversationList, unreadTotal } from "@/components/peers.conversations.tsx";
import { InvitePanel, JoinPanel } from "@/components/peers.invite.tsx";
import { MeDetail } from "@/components/peers.me.detail.tsx";
import { DevicesView } from "@/components/peers.sections.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { useHashRoute, withParams } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { acceptDevice, cancelInvite, fetchPeers, fetchThreads, PHONE_MANAGE_HINT, refreshDirectories, unlinkDevice, type PeerManager, type PeersOverview, type PeerThread } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";

/** The lists are read again this often while the tab is visible (presence and new threads change without a click). */
export const CONTACTS_POLL_MS = 15_000;
const DESCRIPTION = "Your devices, your friends and their managers.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** The server's refusal of a manage verb from a paired phone (peers.api.ts). */
const isPhoneRefusal = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "phone_not_allowed";

type Tab = "devices" | "conversations";

/** `#/contacts`: own devices, friends, requests and invites (each opens a detail panel), and the conversations. `?join=<code>` fills in Join, `?add=1` opens the Add device choices. */
export function ContactsPage({ dataVersion }: { dataVersion: number }) {
  const [data, setData] = useState<PeersOverview | null>(null);
  const [threads, setThreads] = useState<PeerThread[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("devices");
  const route = useHashRoute();
  const add = route.params.has("add");
  const [panel, setPanel] = useState<AddKind | "choose" | null>(add ? "choose" : null);
  const [selected, setSelected] = useState<string | null>(null);
  const [calling, setCalling] = useState<PeerManager | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [links, setLinks] = useState<ReadonlyMap<number, string>>(new Map());
  const [refreshing, setRefreshing] = useState(false);
  const [refused, setRefused] = useState(false);
  const place = useDashboardPlace();
  // A paired phone is neither this computer nor a tunnel: it reads and chats, but the server refuses the owner-only changes.
  const phone = place.local === false && !place.tunnel;
  const manageHint = phone ? PHONE_MANAGE_HINT : undefined;
  const join = route.params.get("join")?.trim() ?? "";

  /** Off-loopback refusals become the friendly panel or the phone hint, never raw error text. */
  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else if (isPhoneRefusal(e)) setNote(PHONE_MANAGE_HINT);
    else setError(couldnt(what, msg(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      const [overview, list] = await Promise.all([fetchPeers(), fetchThreads()]);
      setData(overview);
      setThreads(list.threads);
      setError(null);
    } catch (e) {
      failed("load contacts", e);
    }
  }, [failed]);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, CONTACTS_POLL_MS), [load]);
  useEffect(() => {
    if (!join) return;
    if (phone) setNote(`To join, open this link on your computer. ${PHONE_MANAGE_HINT}`);
    else setPanel("join");
  }, [join, phone]);
  useEffect(() => {
    if (!add) return;
    setPanel("choose"); // also when the page is already mounted
    // Fires hashchange, so the next `?add=1` counts as a new arrival; replaces the entry, so reload and Back do not reopen it.
    location.replace(withParams(route, { add: undefined }));
  }, [add]);

  const run = async (what: string, fn: () => Promise<unknown>): Promise<boolean> => {
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      failed(what, e);
      return false;
    }
  };
  async function refresh() {
    setRefreshing(true);
    try {
      const { stale } = await refreshDirectories();
      setNote(stale.length ? `${stale.length} device(s) did not answer: they may be offline.` : null);
      await load();
    } catch (e) {
      failed("ask the devices", e);
    } finally {
      setRefreshing(false);
    }
  }
  const call = (m: PeerManager) => { setCalling(m); setOpen(null); setSelected(null); setTab("conversations"); };
  const contact = data?.contacts.find((c) => c.deviceId === selected) ?? null;
  const unread = unreadTotal(threads);
  const actions = (
    <>
      <a href="#/messages" className={buttonVariants({ size: "sm", variant: "outline" })}>Messages</a>
      <AddDeviceMenu onPick={setPanel} manageHint={manageHint} />
      <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing || !data?.contacts.length}>{refreshing ? "Asking…" : "Refresh"}</Button>
    </>
  );

  if (refused) return <RemoteOnly what="Contacts" />;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.contacts} title="Contacts" description={DESCRIPTION} actions={actions} />
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {note && <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">{note}</p>}
      {panel === "choose" && (phone
        ? <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">To add a device, open this page on your computer. {PHONE_MANAGE_HINT}</p>
        : <AddDeviceChoices onPick={setPanel} onClose={() => setPanel(null)} />)}
      {(panel === "mine" || panel === "friend") && (
        <InvitePanel key={panel} mine={panel === "mine"} onClose={() => setPanel(null)} onMade={(m) => { setLinks((l) => new Map(l).set(m.expiresAt, m.link)); void load(); }} />
      )}
      {panel === "join" && <JoinPanel initial={join} onClose={() => setPanel(null)} onJoined={(name) => { setNote(`Linked with ${name}.`); setPanel(null); void load(); }} />}
      <Tabs label="Contacts views" idBase="contacts" value={tab} onChange={setTab}
        items={[{ id: "devices", label: "Devices" }, { id: "conversations", label: "Conversations", ...(unread ? { count: unread } : {}) }]} />
      <div id={`contacts-panel-${tab}`} role="tabpanel" aria-labelledby={`contacts-tab-${tab}`} className="flex flex-col gap-4">
        {tab === "devices" && !data && !error && <p role="status" className="text-sm text-muted-foreground">Loading contacts…</p>}
        {tab === "devices" && data && (
          <DevicesView data={data} now={Date.now()} manageHint={manageHint} links={links} onOpen={setSelected} onAddDevice={() => setPanel("choose")}
            onAccept={(d) => void run("accept this device", () => acceptDevice(d))} onDecline={(d) => void run("decline this device", () => unlinkDevice(d))}
            onCancelInvite={(id) => void run("cancel this invite", () => cancelInvite(id))} />
        )}
        {tab === "conversations" && <>
          {calling && <NewThread target={calling} onCancel={() => setCalling(null)} onOpened={(id) => { setCalling(null); setOpen(id); void load(); }} />}
          {open && <ThreadView id={open} onClose={() => { setOpen(null); void load(); }} />}
          <ConversationList threads={threads} onOpen={(id) => { setOpen(id); setCalling(null); }} />
        </>}
      </div>
      {selected === "me" && data && <MeDetail me={data.me} manageHint={manageHint} run={run} onCall={call} onClose={() => setSelected(null)} />}
      {contact && data && (
        <ContactDetail contact={contact} myProjects={data.me.projects.map((p) => p.project)} hidden={data.me.hidden} now={Date.now()}
          manageHint={manageHint} run={run} onCall={call} onClose={() => setSelected(null)} />
      )}
    </div>
  );
}
