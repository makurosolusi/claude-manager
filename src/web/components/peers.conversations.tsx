import { MessagesSquare } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import type { PeerThread } from "@/lib/peers.client.ts";

/** Unread messages across all conversations (the tab's count). */
export const unreadTotal = (threads: PeerThread[]): number => threads.reduce((n, t) => n + (t.unread ?? 0), 0);

/** The Conversations tab: one row per thread, unread first in bold. Titles come from other devices: plain text only. */
export function ConversationList({ threads, onOpen }: { threads: PeerThread[]; onOpen: (id: string) => void }) {
  if (threads.length === 0) return <EmptyState icon={MessagesSquare} size="compact" title="No conversations yet" line="Open a device and press Call next to one of its managers." />;
  return (
    <ul className="flex flex-col divide-y rounded-lg border" aria-label="Conversations">
      {threads.map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => onOpen(t.id)}
            className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring">
            <span className={t.unread ? "min-w-0 truncate font-semibold" : "min-w-0 truncate"}>{t.title || "(no title)"}</span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {t.unread ? <span className="mr-2 rounded-full bg-primary px-1.5 py-0.5 text-primary-foreground" aria-label={`${t.unread} unread`}>{t.unread}</span> : null}
              {t.members} members{t.paused ? " · waits for you" : ""}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
