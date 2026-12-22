import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { conversationHref } from "@/lib/inbox.conversations.ts";
import { type PeerMessageKind, type PeerNotice, usePeerNotices } from "@/lib/peer.notice.ts";

const TITLE: Record<PeerMessageKind, string> = {
  request: "A friend's message needs your yes or no",
  answer: "A friend answered",
  unanswered: "A friend's message got no automatic reply",
  handled: "New message from a friend",
};
/** How long the notice of a message the reply desk handled stays; one that needs the owner stays until closed. */
const HANDLED_MS = 8000;

/** Who wrote, from which device, one preview line, and the way to the message. */
export function PeerNoticeToast({ notice, onClose }: { notice: PeerNotice; onClose: () => void }) {
  const { from, preview, threadId, kind = "request" } = notice.latest;
  const n = notice.ids.length;
  return (
    <Toast tone="info" autoDismissMs={kind === "handled" ? HANDLED_MS : 0} onClose={onClose}>
      <p><strong>{n > 1 ? `${n} new messages from friends` : TITLE[kind]}</strong></p>
      <p className="break-words">From {from}</p>
      {preview && <p className="truncate text-fg-subtle">{preview}</p>}
      <div className="mt-2 flex gap-2">
        <Button size="xs" onClick={() => { location.hash = kind === "request" ? "#/messages" : conversationHref(`t:${threadId}`); onClose(); }}>Open message</Button>
      </div>
    </Toast>
  );
}

/** Mounted once in the app shell. */
export function PeerNotices() {
  const { notice, close } = usePeerNotices();
  return notice ? <PeerNoticeToast notice={notice} onClose={close} /> : null;
}
