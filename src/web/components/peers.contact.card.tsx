import type { ComponentProps } from "react";
import { Unlink } from "lucide-react";
import { DeviceName } from "@/components/name.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { linkingLabel, type PeerLinking } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";

/** A node whose automatic link has not worked yet ("Linking… needs 3.26+ · retry 14:20"). Its name is plain text. */
export function LinkingRow({ linking }: { linking: PeerLinking }) {
  return (
    <li className="flex min-h-11 w-full items-center gap-3 px-3 py-2 text-left text-sm">
      <span role="img" aria-label={PEERS_SAY().notLinked} className="inline-flex shrink-0 text-tone-warning-fg"><Unlink aria-hidden className="size-3.5" /></span>
      <span className="flex min-w-0 flex-1 flex-col">
        <DeviceName name={linking.node} className="font-medium" />
        <span className="text-xs text-muted-foreground">{linkingLabel(linking)}</span>
      </span>
    </li>
  );
}

/**
 * A button that changes who is linked or what is shared. With `hint` (a paired phone) it is off, and the hint is the tooltip of a
 * wrapper, since a disabled button gets no pointer events.
 */
export function ManageButton({ hint, ...props }: ComponentProps<typeof Button> & { hint?: string }) {
  if (hint === undefined) return <Button {...props} />;
  return <span title={hint} className="inline-flex"><Button {...props} disabled /></span>;
}
