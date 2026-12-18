import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { NewThread, ThreadView } from "@/components/peers.chat.tsx";
import { ContactCard, MeCard } from "@/components/peers.contact.card.tsx";
import { InvitePanel, JoinPanel } from "@/components/peers.invite.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { Button } from "@/components/ui/button.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { fetchPeers, fetchThreads, PHONE_MANAGE_HINT, refreshDirectories, type PeerManager, type PeersOverview, type PeerThread } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";

/** The lists are read again this often while the tab is visible (presence and new threads change without a click). */
export const CONTACTS_POLL_MS = 15_000;
const DESCRIPTION = "Your linked devices, what runs on them, and your conversations with their managers. Text from other devices is shown as plain text.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Panel = "invite" | "join" | null;

/** `#/contacts`: linked devices with their projects and managers, a Call button per manager, and the conversation list; no setup needed, Invite a device starts it. Devices added under Remotes appear here by themselves. */
export function ContactsPage({ dataVersion }: { dataVersion: number }) {
  const [data, setData] = useState<PeersOverview | null>(null);
  const [threads, setThreads] = useState<PeerThread[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [calling, setCalling] = useState<PeerManager | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refused, setRefused] = useState(false);
  const place = useDashboardPlace();
  // A paired phone is neither this computer nor a tunnel: it reads and chats, but the server refuses the owner-only writes.
  const phone = place.local === false && !place.tunnel;
  const manageHint = phone ? PHONE_MANAGE_HINT : undefined;

  const load = useCallback(async () => {
    try {
      const [overview, list] = await Promise.all([fetchPeers(), fetchThreads()]);
      setData(overview);
      setThreads(list.threads);
      setError(null);
    } catch (e) {
      if (isLocalOnly(e)) setRefused(true); else setError(couldnt("load contacts", msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, CONTACTS_POLL_MS), [load]);

  async function refresh() {
    setRefreshing(true);
    try {
      const { stale } = await refreshDirectories();
      setNote(stale.length ? `${stale.length} device(s) did not answer: they may be offline.` : null);
      await load();
    } catch (e) {
      setError(couldnt("ask the devices", msg(e)));
    } finally {
      setRefreshing(false);
    }
  }
  const call = (m: PeerManager) => { setCalling(m); setOpen(null); };
  const actions = (
    <>
      <Button size="sm" onClick={() => setPanel("invite")} disabled={phone} title={manageHint}>Invite a device</Button>
      <Button size="sm" variant="outline" onClick={() => setPanel("join")} disabled={phone} title={manageHint}>Join with a code</Button>
      <Button size="sm" variant="outline" onClick={() => void refresh()} disabled={refreshing || !data?.contacts.length}>{refreshing ? "Asking…" : "Refresh"}</Button>
    </>
  );
  const empty = data !== null && data.contacts.length === 0;

  if (refused) return <RemoteOnly what="Contacts" />;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.contacts} title="Contacts" description={DESCRIPTION} actions={actions} />
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
      {panel === "invite" && <InvitePanel onClose={() => setPanel(null)} />}
      {panel === "join" && <JoinPanel onClose={() => setPanel(null)} onJoined={(name) => { setNote(`Linked with ${name}.`); setPanel(null); void load(); }} />}
      {!data && !error && <p role="status" className="text-sm text-muted-foreground">Loading contacts…</p>}
      {empty && (
        <EmptyState icon={Users} title="No linked devices yet" line="Link another computer or a teammate's device to talk between managers. Devices you add under Remotes link themselves; for anything else, make a code and open it there."
          action={phone ? undefined : { label: "Invite a device", onClick: () => setPanel("invite") }} />
      )}
      {data && <MeCard me={data.me} onCall={call} onChanged={() => void load()} onError={setError} manageHint={manageHint} />}
      {data && data.contacts.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Linked devices">
          {data.contacts.map((c) => <ContactCard key={c.deviceId} contact={c} now={Date.now()} onCall={call} onChanged={() => void load()} onError={setError} manageHint={manageHint} />)}
        </ul>
      )}
      {calling && <NewThread target={calling} onCancel={() => setCalling(null)} onOpened={(id) => { setCalling(null); setOpen(id); void load(); }} />}
      {open && <ThreadView id={open} onClose={() => setOpen(null)} />}
      {threads.length > 0 && (
        <section aria-label="Conversations" className="flex flex-col gap-2">
          <h2 className="text-sm font-medium">Conversations</h2>
          <ul className="flex flex-col gap-1">
            {threads.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => { setOpen(t.id); setCalling(null); }} className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-accent">
                  <span className="min-w-0 truncate">{t.title || "(no title)"}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{t.members} members{t.paused ? " · waits for you" : ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
