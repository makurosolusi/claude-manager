import { ManageButton } from "@/components/peers.contact.card.tsx";
import { contactOff, type OffLine } from "@/lib/inbox.thread.view.ts";
import type { MessageSettings } from "@/lib/messages.client.ts";
import type { PeerContact } from "@/lib/peers.client.ts";

// The message switches have no control on any page; one that is not at its default says so in a line, with the button that puts it back.

interface OffProps { busy?: boolean; /** Why it cannot be changed here (a paired phone, a read-only dashboard). */ hint?: string; onTurnOn: (line: OffLine) => void }

/** One line. Names come from other devices: plain text only. */
export function OffRow({ line, busy, hint, onTurnOn }: OffProps & { line: OffLine }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
      <p className="min-w-0 text-tone-warning-fg [overflow-wrap:anywhere]">{line.text}</p>
      <ManageButton type="button" size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} hint={hint} aria-label={`${line.label}: ${line.text}`} onClick={() => onTurnOn(line)}>{line.label}</ManageButton>
    </div>
  );
}

/** The line for one person, or nothing when their messages come through. `settings` null: only what the contact itself says. */
export function ContactOff({ contact, settings, ...p }: OffProps & { contact: PeerContact; settings: MessageSettings | null }) {
  const line = contactOff(contact, settings);
  return line && <OffRow line={line} {...p} />;
}
