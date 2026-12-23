import { Send } from "lucide-react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { pendingLabel } from "@/lib/claude.retry.ts";
import { words } from "../../lang/lang.ts";

// His messages that are not with the manager yet: one that waits for its turn (E13), and one that never left the box (E14).

const SAY = words(
  {
    takenBack: (name: string) => `Taken back. ${name} never read it.`, put: "Put it in the box", dismiss: "Dismiss", read: "It was read already.",
    noAnswer: "No answer. It may still be waiting.", change: "Change", takeBack: "Take back", send: "Send", sendNow: "Not sent yet. Send it now?", notSent: "Not sent yet",
  },
  {
    takenBack: (name) => `Ditarik kembali. ${name} tidak sempat membacanya.`, put: "Taruh di kotak", dismiss: "Tutup", read: "Sudah dibaca.",
    noAnswer: "Tidak ada jawaban. Mungkin masih menunggu.", change: "Ubah", takeBack: "Tarik kembali", send: "Kirim", sendNow: "Belum terkirim. Kirim sekarang?", notSent: "Belum terkirim",
  },
);

const ACT = "ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** What stands under a message on its way: until the manager reads it he can change it or take it back. */
export function QueuedLine({ message: p, running, name, onTakeBack, onEdit, onDismiss }: {
  message: Pick<PendingSend, "uuid" | "back">; running: boolean; name: string;
  /** Asks for it back; `change`: its words go into the message box again. Absent where he may not. */
  onTakeBack?: (change: boolean) => void;
  onEdit?: () => void; onDismiss: () => void;
}) {
  const t = SAY();
  if (p.back === "done") {
    return (
      <>
        {t.takenBack(name)}
        {onEdit && <button type="button" className={ACT} onClick={onEdit}>{t.put}</button>}
        <button type="button" className={ACT} onClick={onDismiss}>{t.dismiss}</button>
      </>
    );
  }
  const label = pendingLabel(!!p.uuid, running, name);
  if (p.back === "read") return <>{t.read}</>;
  if (!p.uuid || !running || !onTakeBack) return <>{label}</>;
  const busy = p.back === "asking";
  return (
    <>
      {p.back === "failed" ? t.noAnswer : label}
      <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(true)}>{t.change}</button>
      <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(false)}>{t.takeBack}</button>
    </>
  );
}

/** Over the words that could not be sent because Claude was off. Once it runs again: one press, never by itself. */
export function NotSentLine({ ready, busy, onSend }: { ready: boolean; busy: boolean; onSend: () => void }) {
  const t = SAY();
  return (
    <Strip tone="info" icon={Send} action={ready ? <Button type="button" size="sm" disabled={busy} onClick={onSend} className="max-sm:min-h-11">{t.send}</Button> : undefined}>
      {ready ? t.sendNow : t.notSent}
    </Strip>
  );
}
