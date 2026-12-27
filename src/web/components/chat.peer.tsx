import { MessagesSquare } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import { parsePeer } from "../../managers/peer.message.ts";
import { peerLine } from "@/lib/workspace.notify.ts";

/** A turn's peer messages on the manager's side: one quiet line each, closed until clicked. The sender's id is a tooltip only. */
export function PeerLines({ text, workers = null }: { text: string; workers?: readonly WorkerView[] | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {parsePeer(text)?.map((p, i) => (
        <details key={i} className="min-w-0 text-xs text-muted-foreground">
          <summary title={p.from} className="w-fit cursor-pointer rounded-sm outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 max-sm:content-center"><MessagesSquare aria-hidden className="mr-1.5 inline size-3.5 align-text-bottom" />{peerLine(p, workers)}</summary>
          <p className="mt-1 border-l pl-3 break-words whitespace-pre-wrap">{p.body}</p>
        </details>
      ))}
    </div>
  );
}
