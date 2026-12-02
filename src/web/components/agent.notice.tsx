import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { AGENT_LIVE_NOTE } from "@/lib/agent.copy.ts";
import type { Notice } from "@/lib/agent.write.ts";

/** Page notice after a write (or a read-only redirect), with Undo when the write can be taken back; success adds the live-pickup note. `toast` floats it at the bottom of the screen so it is seen wherever the owner acted. */
export function AgentNotice({ notice, onClose, toast }: { notice: Notice | null; onClose: () => void; toast?: boolean }) {
  if (!notice) return null;
  const bar = (
    <NoticeBar tone={notice.tone} onClose={onClose}>
      {notice.text}
      {notice.undo && <Button size="sm" variant="link" className="ml-1 h-auto py-0 text-current underline" onClick={() => { onClose(); notice.undo!(); }}>Undo</Button>}
      {notice.live && <span className="mt-0.5 block text-xs opacity-80">{AGENT_LIVE_NOTE}</span>}
    </NoticeBar>
  );
  return toast ? <div className="fixed inset-x-4 bottom-4 z-50 rounded-md bg-card shadow-lg sm:left-auto sm:w-[28rem]">{bar}</div> : bar;
}
