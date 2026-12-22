import { useCallback, useEffect, useState } from "react";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { acceptDevice, fetchPeers, groupContacts, projectCount, projectPatch, setPerms, sharesProject, unlinkDevice, type PeerContact } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { inboxPartHref } from "@/lib/shell.routes.ts";

/** The card is read again this often while the tab is visible. */
export const CONTACTS_POLL_MS = 30_000;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
const BTN = "max-sm:h-11";

/** Managers a contact shares with this device, over all its projects. */
export const managerCount = (c: Pick<PeerContact, "projects">): number => c.projects.reduce((n, p) => n + p.managers.length, 0);
/** "3 projects · 5 managers", or "No projects shared yet". */
export function countsText(c: Pick<PeerContact, "projects">): string {
  const m = managerCount(c);
  return c.projects.length === 0 ? "No projects shared yet" : `${projectCount(c.projects.length)} · ${m} manager${m === 1 ? "" : "s"}`;
}

interface RowProps { contact: PeerContact; busy: boolean; open: boolean; onToggleOpen: () => void; onAct: (what: string, fn: () => Promise<unknown>) => void }

/** One contact: dot, name, Your device/Friend, counts, the inline buttons, and (expanded) one tick per project it may see. */
export function ContactRow({ contact: c, busy, open, onToggleOpen, onAct }: RowProps) {
  const all = c.projects.map((p) => p.project);
  const pending = c.state === "pending";
  return (
    <li className="flex min-w-0 flex-col gap-1 px-2 py-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {c.online ? <LiveDot tone="success" label="Online" /> : <span role="img" aria-label="Offline" className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />}
        <button type="button" aria-expanded={open} onClick={onToggleOpen} title={c.name} className={cn("min-h-9 min-w-32 flex-1 truncate text-left font-medium max-sm:min-h-11", FOCUS)}>{c.name}</button>
        <span className="rounded-full border px-1.5 text-[11px]">{c.trust === "mine" ? "Your device" : "Friend"}</span>
        {pending ? (
          <>
            <Button size="sm" className={BTN} disabled={busy} aria-label={`Accept ${c.name}`} onClick={() => onAct("accept", () => acceptDevice(c.deviceId))}>Accept</Button>
            <Button size="sm" variant="outline" className={BTN} disabled={busy} aria-label={`Decline ${c.name}`} onClick={() => onAct("decline", () => unlinkDevice(c.deviceId))}>Decline</Button>
          </>
        ) : c.blocked ? <span className="text-muted-foreground">Blocked</span> : (
          <Button size="sm" variant="outline" className={BTN} disabled={busy} aria-label={`${c.perms.call ? "Revoke" : "Allow"} ${c.name} to message my managers`}
            onClick={() => onAct("change what they may do", () => setPerms(c.deviceId, { call: !c.perms.call }))}>{c.perms.call ? "Stop messages" : "Allow messages"}</Button>
        )}
      </div>
      <p className="break-words text-[11px] text-muted-foreground">{pending ? "Wants to link with you. " : ""}{countsText(c)}</p>
      {open && !pending && (
        <fieldset className="flex min-w-0 flex-col gap-0.5 border-t pt-1" disabled={busy}>
          <legend className="max-w-full break-words text-[11px] text-muted-foreground">Projects {c.name} may see</legend>
          {all.length === 0 && <p className="text-[11px] text-muted-foreground">They have not shared a project yet.</p>}
          {all.map((p) => (
            <label key={p} className="flex min-h-9 items-center gap-2 max-sm:min-h-11">
              <input type="checkbox" checked={sharesProject(c.perms, p)}
                onChange={() => onAct("change shared projects", () => setPerms(c.deviceId, projectPatch(c.perms, p)))} />
              <span className="min-w-0 truncate">{p}</span>
            </label>
          ))}
        </fieldset>
      )}
    </li>
  );
}

/** The rows, requests first, then own devices, then friends; 5 at a time with "See all" (`panel`: 20, no "See all"). */
export function ContactRows({ contacts, panel = false, ...rest }: Omit<RowProps, "contact" | "open" | "onToggleOpen"> & { contacts: readonly PeerContact[]; openId: string | null; onOpen: (id: string) => void; panel?: boolean }) {
  const g = groupContacts([...contacts]);
  const { openId, onOpen, ...row } = rest;
  const { visible, left, more } = useShowMore([...g.requests, ...g.mine, ...g.friends], { initial: panel ? SHOW_MORE_PANEL : SHOW_MORE_WIDGET });
  return (
    <>
      <ul aria-label="Contacts" className="flex flex-col divide-y rounded-md border">
        {visible.map((c) => <ContactRow key={c.deviceId} contact={c} {...row} open={openId === c.deviceId} onToggleOpen={() => onOpen(openId === c.deviceId ? "" : c.deviceId)} />)}
      </ul>
      <ShowMore left={left} onMore={more} seeAll={panel ? undefined : { href: inboxPartHref("/contacts") }} />
    </>
  );
}

/** What the Contacts card shows: the linked devices with their inline controls (`panel`: the expanded view). */
export function ContactsBody({ dataVersion = 0, panel = false }: { dataVersion?: number; panel?: boolean }) {
  const [contacts, setContacts] = useState<PeerContact[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setContacts((await fetchPeers()).contacts);
      setError(null);
    } catch (e) {
      setError(couldnt("load contacts", msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, CONTACTS_POLL_MS), [load]);
  const act = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(couldnt(what, msg(e)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" className={BTN} onClick={() => void load()}>Try again</Button>
        </div>
      )}
      {!contacts && !error && <p role="status" className="text-xs text-muted-foreground">Loading…</p>}
      {contacts?.length === 0 && (
        <EmptyState size="compact" icon={Users} title="No linked devices" line="Link your other computers or a friend's to message their managers."
          action={panel ? undefined : { label: "Open People", href: inboxPartHref("/contacts") }} />
      )}
      {contacts && contacts.length > 0 && <ContactRows contacts={contacts} panel={panel} busy={busy} openId={openId} onOpen={(id) => setOpenId(id || null)} onAct={(what, fn) => void act(what, fn)} />}
    </div>
  );
}
