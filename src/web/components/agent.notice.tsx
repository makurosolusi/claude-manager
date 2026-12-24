import { NoticeBar } from "@/components/notice.bar.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { AGENT_LIVE_NOTE } from "@/lib/agent.copy.ts";
import type { Notice } from "@/lib/agent.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ undo: "Undo" }, { undo: "Batalkan" });

/** Page notice after a write (or a read-only redirect), with Undo when the write can be taken back; success adds the live-pickup note. `toast` floats it at the bottom of the screen so it is seen wherever the owner acted. */
export function AgentNotice({ notice, onClose, toast }: { notice: Notice | null; onClose: () => void; toast?: boolean }) {
  if (!notice) return null;
  const body = (
    <>
      {notice.text}
      {notice.undo && <Button size="sm" variant="link" className="ml-1 h-auto py-0 text-current underline" onClick={() => { onClose(); notice.undo!(); }}>{SAY().undo}</Button>}
      {notice.action && <Button size="sm" variant="link" className="ml-1 h-auto py-0 text-current underline" onClick={notice.action.run}>{notice.action.label}</Button>}
      {notice.live && <span className="mt-0.5 block text-xs opacity-80">{AGENT_LIVE_NOTE}</span>}
    </>
  );
  return toast ? <Toast tone={notice.tone} onClose={onClose} wide>{body}</Toast> : <NoticeBar tone={notice.tone} onClose={onClose}>{body}</NoticeBar>;
}
