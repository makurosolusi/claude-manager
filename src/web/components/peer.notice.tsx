import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { type PeerNotice, usePeerNotices } from "@/lib/peer.notice.ts";

/** Who wrote, from which device, one preview line, and the way to the message. */
export function PeerNoticeToast({ notice, onClose }: { notice: PeerNotice; onClose: () => void }) {
  const { from, preview } = notice.latest;
  const n = notice.ids.length;
  return (
    <Toast tone="info" autoDismissMs={0} onClose={onClose}>
      <p><strong>{n > 1 ? `${n} new messages wait for your review` : "A new message waits for your review"}</strong></p>
      <p className="break-words">From {from}</p>
      {preview && <p className="truncate text-fg-subtle">{preview}</p>}
      <div className="mt-2 flex gap-2">
        <Button size="xs" onClick={() => { location.hash = "#/messages"; onClose(); }}>Open message</Button>
      </div>
    </Toast>
  );
}

/** Mounted once in the app shell. */
export function PeerNotices() {
  const { notice, close } = usePeerNotices();
  return notice ? <PeerNoticeToast notice={notice} onClose={close} /> : null;
}
