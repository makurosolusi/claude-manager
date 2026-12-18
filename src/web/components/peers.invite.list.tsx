import { useState } from "react";
import { InviteQr } from "@/components/peers.invite.tsx";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { clock, splitInvites, type PeerInvite } from "@/lib/peers.client.ts";

/** Why Show QR is off for an invite made earlier: the code is shown once, when it is made (the server keeps its secret). */
export const QR_GONE_HINT = "The code is shown only when it is made. Cancel this invite and make a new one.";

/**
 * The friend invites still open, each with Show QR (for codes made in this visit) and Cancel. Invites for the owner's own devices,
 * most made automatically to link them, are one muted line: they are not friend invites and have nothing to act on.
 */
export function PendingInvites({ invites, links, manageHint, onCancel }: {
  invites: PeerInvite[];
  /** Codes made in this visit, by their end time (the list carries no code). */
  links: ReadonlyMap<number, string>;
  manageHint?: string;
  onCancel: (id: string) => void;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const { friends, others } = splitInvites(invites);
  if (friends.length === 0 && others === 0) return null;
  return (
    <section aria-labelledby="peers-invites-h" className="flex flex-col gap-1">
      <h2 id="peers-invites-h" className="px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pending invites ({friends.length})</h2>
      <ul className="flex flex-col divide-y rounded-lg border">
        {friends.map((i) => {
          const link = links.get(i.expiresAt);
          return (
            <li key={i.id} className="flex flex-col gap-3 px-3 py-2">
              <div className="flex min-h-11 flex-wrap items-center gap-3 text-sm">
                <span className="flex-1">Friend · ends {clock(i.expiresAt)}</span>
                <ManageButton size="xs" variant="outline" hint={link ? manageHint : manageHint ?? QR_GONE_HINT} aria-expanded={shown === i.id}
                  onClick={() => setShown(shown === i.id ? null : i.id)}>{shown === i.id ? "Hide QR" : "Show QR"}</ManageButton>
                <ManageButton size="xs" variant="ghost" hint={manageHint} aria-label={`Cancel the invite that ends ${clock(i.expiresAt)}`} onClick={() => onCancel(i.id)}>Cancel</ManageButton>
              </div>
              {shown === i.id && link && <InviteQr link={link} />}
            </li>
          );
        })}
      </ul>
      {others > 0 && <p className="px-3 text-xs text-muted-foreground">Also open: {others} automatic invite{others === 1 ? "" : "s"} that link your own devices.</p>}
    </section>
  );
}
