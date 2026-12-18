import { ChevronRight } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { deviceLine, grantsText, linkingLabel, projectCount, type PeerContact, type PeerLinking, type PeerMe } from "@/lib/peers.client.ts";

// The Contacts rows, in the style of a machines list: status dot, name, short id, one muted status line, a count, and a chevron
// that opens the detail panel. Names and ids come from other devices: plain text only. Every row is at least 44 px high.

const ROW = "flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring";

type Dot = "online" | "offline" | "linking";
function StatusDot({ state }: { state: Dot }) {
  const label = state === "online" ? "Online" : state === "linking" ? "Not linked yet" : "Offline";
  return <span role="img" aria-label={label} className={cn("size-2.5 shrink-0 rounded-full", state === "online" ? "bg-tone-success" : state === "linking" ? "border-2 border-tone-warning" : "border-2 border-muted-foreground/50")} />;
}

/** Name, short id and a muted status line, then `end` (a count or buttons). */
function RowBody({ dot, name, tag, line, end }: { dot: Dot; name: string; tag?: string; line: string; end?: ReactNode }) {
  return (
    <>
      <StatusDot state={dot} />
      <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
        <span className="flex min-w-0 items-baseline gap-2 sm:w-56 sm:shrink-0">
          <span className="truncate font-medium">{name}</span>
          {tag && <span className="shrink-0 font-mono text-xs text-muted-foreground">#{tag}</span>}
        </span>
        <span className="truncate text-xs text-muted-foreground sm:text-sm">{line}</span>
      </span>
      {end}
    </>
  );
}

/** This device, first under My devices. */
export function MeRow({ me, onOpen }: { me: PeerMe; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`${me.name}, this device: details`} className={cn(ROW, FOCUS, "hover:bg-surface-hover")}>
        <RowBody dot="online" name={me.name} tag={me.tag} line="This device" end={<RowEnd text={projectCount(me.projects.length)} />} />
      </button>
    </li>
  );
}

const RowEnd = ({ text }: { text: string }) => (
  <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
    {text && <span className="hidden sm:inline">{text}</span>}
    <ChevronRight aria-hidden className="size-4" />
  </span>
);

/** An own device or a friend; opens the detail panel. */
export function DeviceRow({ contact, now, onOpen }: { contact: PeerContact; now: number; onOpen: () => void }) {
  const mine = contact.trust === "mine";
  const line = [deviceLine(contact, now), contact.via ? `via ${contact.via}` : "", mine ? "" : grantsText(contact.perms)].filter(Boolean).join(" · ");
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`${contact.name}: details`} className={cn(ROW, FOCUS, "hover:bg-surface-hover")}>
        <RowBody dot={contact.online ? "online" : "offline"} name={contact.name} tag={contact.tag} line={line} end={<RowEnd text={projectCount(contact.projects.length)} />} />
      </button>
    </li>
  );
}

/** A node whose automatic link has not worked yet ("Linking… needs 3.26+ · retry 14:20"). */
export function LinkingRow({ linking }: { linking: PeerLinking }) {
  return <li className={ROW}><RowBody dot="linking" name={linking.node} line={linkingLabel(linking)} /></li>;
}

/**
 * A button that changes who is linked or what is shared. With `hint` (a paired phone) it is off, and the hint is the tooltip of a
 * wrapper, since a disabled button gets no pointer events.
 */
export function ManageButton({ hint, ...props }: ComponentProps<typeof Button> & { hint?: string }) {
  if (hint === undefined) return <Button {...props} />;
  return <span title={hint} className="inline-flex"><Button {...props} disabled /></span>;
}

/** A friend who joined with an invite and waits for Accept or Decline. */
export function RequestRow({ contact, onAccept, onDecline, manageHint }: { contact: PeerContact; onAccept: () => void; onDecline: () => void; manageHint?: string }) {
  return (
    <li className={cn(ROW, "flex-wrap")}>
      <RowBody dot="offline" name={contact.name} tag={contact.tag} line="wants to link" end={
        <span className="flex shrink-0 gap-2">
          <ManageButton size="xs" hint={manageHint} aria-label={`Accept ${contact.name}`} onClick={onAccept}>Accept</ManageButton>
          <ManageButton size="xs" variant="outline" hint={manageHint} aria-label={`Decline ${contact.name}`} onClick={onDecline}>Decline</ManageButton>
        </span>
      } />
    </li>
  );
}
