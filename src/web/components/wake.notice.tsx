import { composerSeen, usePageLook } from "@/components/talk.pill.tsx";
import { Toast } from "@/components/toaster.tsx";
import { dismissWakeNote, useWake } from "@/lib/wake.app.ts";

const TONE = { held: "info", sent: "success" } as const;

/** What "hai manager" has to say where no message box can show it (T-2760): a sentence that was not sent, a microphone that is blocked. */
export function WakeNotice() {
  const { note } = useWake();
  const boxSeen = usePageLook(note !== null, () => note !== null && composerSeen(), false);
  if (!note || boxSeen) return null;
  const { text, href, link, kind } = note;
  return (
    <Toast tone={kind ? TONE[kind] : "warning"} onClose={dismissWakeNote} autoDismissMs={0} action={href && link ? { label: link, onClick: () => { location.hash = href; } } : undefined}>
      <span className="break-words">{text}</span>
    </Toast>
  );
}
