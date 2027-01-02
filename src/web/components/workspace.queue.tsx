import { Clock } from "lucide-react";
import type { PendingSend } from "@/components/manager.session.actions.tsx";
import { pendingLabel } from "@/lib/claude.retry.ts";
import { inLineWords } from "@/lib/managers.status.ts";
import { words } from "../../lang/lang.ts";

// His messages that wait for their turn with the manager (E13).

const SAY = words(
  {
    takenBack: (name: string) => `Taken back. ${name} never read it.`, put: "Put it in the box", dismiss: "Dismiss", read: "It was read already.",
    noAnswer: "No answer. It may still be waiting.", change: "Change", takeBack: "Take back",
  },
  {
    takenBack: (name) => `Ditarik kembali. ${name} tidak sempat membacanya.`, put: "Taruh di kotak", dismiss: "Tutup", read: "Sudah dibaca.",
    noAnswer: "Tidak ada jawaban. Mungkin masih menunggu.", change: "Ubah", takeBack: "Tarik kembali",
  },
);

const ACT = "ml-2 underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-60 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** What stands under a message on its way: until the manager reads it he can change it or take it back. */
export function QueuedLine({ message: p, running, name, answered, onTakeBack, onEdit, onDismiss }: {
  message: Pick<PendingSend, "uuid" | "back" | "before" | "bare">; running: boolean; name: string;
  /** A sentence said at once stands behind the message. */
  answered?: boolean;
  /** Asks for it back; `change`: its words go into the message box again. Absent where he may not. */
  onTakeBack?: (change: boolean) => void;
  onEdit?: () => void; onDismiss: () => void;
}) {
  const t = SAY();
  if (p.back === "done") {
    return (
      <>
        {t.takenBack(name)}
        {onEdit && !p.bare && <button type="button" className={ACT} onClick={onEdit}>{t.put}</button>}
        <button type="button" className={ACT} onClick={onDismiss}>{t.dismiss}</button>
      </>
    );
  }
  const waits = p.before !== undefined;
  const label = waits ? inLineWords(p.before!) : pendingLabel(!!p.uuid, running, name, answered);
  if (p.back === "read") return <>{t.read}</>;
  const clock = <Clock aria-hidden className="mr-1 inline size-3.5 align-text-bottom" />;
  if (!p.uuid || !(running || waits) || !onTakeBack) return <>{clock}{label}</>;
  const busy = p.back === "asking";
  return (
    <>
      {clock}{p.back === "failed" ? t.noAnswer : label}
      {/* One piece, so on a phone neither button wraps alone. */}
      <span className="whitespace-nowrap">
        {!p.bare && <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(true)}>{t.change}</button>}
        <button type="button" className={ACT} disabled={busy} onClick={() => onTakeBack(false)}>{t.takeBack}</button>
      </span>
    </>
  );
}
