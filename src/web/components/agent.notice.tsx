import { NoticeBar } from "@/components/notice.bar.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { agentLiveNote } from "@/lib/agent.copy.ts";
import type { Notice } from "@/lib/agent.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ undo: "Undo" }, { undo: "Batalkan" });

/** Page notice after a write (or a read-only redirect), with Undo when the write can be taken back; success adds the live-pickup note. `toast` floats it at the bottom of the screen so it is seen wherever the owner acted. */
export function AgentNotice({ notice, onClose, toast }: { notice: Notice | null; onClose: () => void; toast?: boolean }) {
  if (!notice) return null;
  // Floating, a button looks like every toast's button; in the page it stays a link in the line.
  const look = toast ? { size: "xs", variant: "outline" } as const : { size: "sm", variant: "link", className: "ml-1 h-auto py-0 text-current underline" } as const;
  // Closed before undo runs, so a notice that undo sets is kept; this is why it is not the toast's `action`.
  const buttons = (notice.undo || notice.action) && (
    <>
      {notice.undo && <Button {...look} onClick={() => { onClose(); notice.undo!(); }}>{SAY().undo}</Button>}
      {notice.action && <Button {...look} onClick={notice.action.run}>{notice.action.label}</Button>}
    </>
  );
  const body = (
    <>
      {notice.text}
      {!toast && buttons}
      {notice.live && <span className="mt-0.5 block text-xs opacity-80">{agentLiveNote()}</span>}
      {toast && buttons && <div className="mt-2 flex flex-wrap gap-2">{buttons}</div>}
    </>
  );
  return toast ? <Toast tone={notice.tone} onClose={onClose}>{body}</Toast> : <NoticeBar tone={notice.tone} onClose={onClose}>{body}</NoticeBar>;
}
