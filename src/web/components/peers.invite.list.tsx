import { useState } from "react";
import { Mail } from "lucide-react";
import { InviteQr } from "@/components/peers.invite.tsx";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { clock, splitInvites, type PeerInvite } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";
import { words } from "../../lang/lang.ts";

const HINT = words(
  { qrGone: "The code is shown only when it is made. Cancel this invite and make a new one." },
  { qrGone: "Kode hanya ditampilkan saat dibuat. Batalkan undangan ini lalu buat yang baru." },
);
/** Why Show QR is off for an invite made earlier: the code is shown once, when it is made (the server keeps its secret). */
export const QR_GONE_HINT = HINT("en").qrGone;

/**
 * The friend invites still open, each with Show QR (for codes made in this visit) and Cancel. Invites for the owner's own devices,
 * most made automatically to link them, are one muted line: they are not friend invites and have nothing to act on.
 */
export function PendingInvites({ invites, links, onCancel }: {
  invites: PeerInvite[];
  /** Codes made in this visit, by their end time (the list carries no code). */
  links: ReadonlyMap<number, string>;
  onCancel: (id: string) => void;
}) {
  const [shown, setShown] = useState<string | null>(null);
  const { friends, others } = splitInvites(invites);
  if (friends.length === 0 && others === 0) return null;
  const t = PEERS_SAY();
  return (
    <section aria-labelledby="peers-invites-h" className="flex flex-col gap-1">
      <h2 id="peers-invites-h" className="flex items-center gap-1.5 px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Mail aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.pending(friends.length)}</h2>
      <ul className="flex flex-col gap-1">
        {friends.map((i) => {
          const link = links.get(i.expiresAt);
          return (
            <li key={i.id} className="flex flex-col gap-3 rounded-lg bg-foreground/[0.04] px-3 py-2">
              <div className="flex min-h-11 flex-wrap items-center gap-3 text-sm">
                <span className="flex-1">{t.friendEnds(clock(i.expiresAt))}</span>
                <ManageButton size="xs" variant="outline" hint={link ? undefined : HINT().qrGone} aria-expanded={shown === i.id}
                  onClick={() => setShown(shown === i.id ? null : i.id)}>{shown === i.id ? t.hideQr : t.showQr}</ManageButton>
                <Button size="xs" variant="ghost" aria-label={t.cancelInvite(clock(i.expiresAt))} onClick={() => onCancel(i.id)}>{t.cancel}</Button>
              </div>
              {shown === i.id && link && <InviteQr link={link} />}
            </li>
          );
        })}
      </ul>
      {others > 0 && <p className="px-3 text-xs text-muted-foreground">{t.autoOpen(others)}</p>}
    </section>
  );
}
