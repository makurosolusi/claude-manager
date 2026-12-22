import type { ReactNode } from "react";
import { Users } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { DeviceRow, LinkingRow, MeRow, RequestRow } from "@/components/peers.contact.card.tsx";
import { PendingInvites } from "@/components/peers.invite.list.tsx";
import { groupContacts, type PeersOverview } from "@/lib/peers.client.ts";

function Group({ id, title, count, children }: { id: string; title: string; count: number; children: ReactNode }) {
  return (
    <section aria-labelledby={`peers-${id}-h`} className="flex flex-col gap-1">
      <h2 id={`peers-${id}-h`} className="px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title} ({count})</h2>
      <ul className="flex flex-col divide-y rounded-lg border">{children}</ul>
    </section>
  );
}

export interface DevicesViewProps {
  data: PeersOverview;
  now: number;
  manageHint?: string;
  /** Codes made in this visit, by end time (for Show QR). */
  links: ReadonlyMap<number, string>;
  /** Opens the detail panel: a contact's device id, or "me". */
  onOpen: (device: string) => void;
  onAccept: (device: string) => void;
  onDecline: (device: string) => void;
  onCancelInvite: (id: string) => void;
  onAddDevice: () => void;
}

/** The Devices tab: My devices (this one first, then nodes still linking), Friends, Requests and Pending invites. */
export function DevicesView({ data, now, manageHint, links, onOpen, onAccept, onDecline, onCancelInvite, onAddDevice }: DevicesViewProps) {
  const { mine, friends, requests } = groupContacts(data.contacts);
  const empty = data.contacts.length === 0 && data.linking.length === 0 && data.invites.length === 0;
  return (
    <div className="flex flex-col gap-5">
      <Group id="mine" title="My devices" count={1 + mine.length + data.linking.length}>
        <MeRow me={data.me} onOpen={() => onOpen("me")} />
        {mine.map((c) => <DeviceRow key={c.deviceId} contact={c} now={now} onOpen={() => onOpen(c.deviceId)} />)}
        {data.linking.map((l) => <LinkingRow key={l.node} linking={l} />)}
      </Group>
      {empty && (
        <EmptyState icon={Users} size="compact" title="No devices yet" line="Link another computer running claude-manager and your managers can message each other. No SSH needed."
          action={manageHint ? undefined : { label: "Add device", onClick: onAddDevice }} />
      )}
      {friends.length > 0 && (
        <Group id="friends" title="Friends" count={friends.length}>
          {friends.map((c) => <DeviceRow key={c.deviceId} contact={c} now={now} onOpen={() => onOpen(c.deviceId)} />)}
        </Group>
      )}
      {requests.length > 0 && (
        <Group id="requests" title="Requests" count={requests.length}>
          {requests.map((c) => <RequestRow key={c.deviceId} contact={c} manageHint={manageHint} onAccept={() => onAccept(c.deviceId)} onDecline={() => onDecline(c.deviceId)} />)}
        </Group>
      )}
      <PendingInvites invites={data.invites} links={links} manageHint={manageHint} onCancel={onCancelInvite} />
    </div>
  );
}
