import { Send } from "lucide-react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { pendingLabel } from "@/lib/claude.retry.ts";

// His messages that are not with the manager yet: one that waits for its turn (E13), and one that never left the box (E14).

const ACT = "ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** What stands under a message on its way: until the manager reads it he can change it or take it back. */
export function QueuedLine({ message: p, running, name, onTakeBack, onEdit, onDismiss }: {
  message: Pick<PendingSend, "uuid" | "back">; running: boolean; name: string;
  /** Asks for it back; `change`: its words go into the message box again. Absent where he may not. */
  onTakeBack?: (change: boolean) => void;
  onEdit?: () => void; onDismiss: () => void;
}) {
  if (p.back === "done") {
    return (
      <>
        Taken back. {name} never read it.
        {onEdit && <button type="button" className={ACT} onClick={onEdit}>Put it in the box</button>}
        <button type="button" className={ACT} onClick={onDismiss}>Dismiss</button>
      </>
    );
  }
  const label = pendingLabel(!!p.uuid, running, name);
  if (p.back === "read") return <>It was read already.</>;
  if (!p.uuid || !running || !onTakeBack) return <>{label}</>;
  const busy = p.back === "asking";
  return (
    <>
      {p.back === "failed" ? "No answer. It may still be waiting." : label}
      <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(true)}>Change</button>
      <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(false)}>Take back</button>
    </>
  );
}

/** Over the words that could not be sent because Claude was off. Once it runs again: one press, never by itself. */
export function NotSentLine({ ready, busy, onSend }: { ready: boolean; busy: boolean; onSend: () => void }) {
  return (
    <Strip tone="info" icon={Send} action={ready ? <Button type="button" size="sm" disabled={busy} onClick={onSend} className="max-sm:min-h-11">Send</Button> : undefined}>
      {ready ? "Not sent yet. Send it now?" : "Not sent yet"}
    </Strip>
  );
}
