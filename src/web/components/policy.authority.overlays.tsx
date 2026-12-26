import { useManagerLabel } from "@/components/notes.author.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtTime } from "@/lib/format.ts";
import { startCap } from "@/lib/plain.names.ts";
import { byLabel, clock, isOver, timeLeft } from "@/lib/authority.client.ts";
import { capVerb } from "@/lib/protection.text.ts";
import { words } from "../../lang/lang.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";

const BTN = "min-h-11 sm:min-h-0";
const SAY = words(
  {
    none: "No temporary permissions right now.", let: "let", until: "until", ended: "ended", left: (time: string) => `${time} left`,
    revoke: "Revoke", revokeAll: "Revoke all",
  },
  {
    none: "Saat ini tidak ada izin sementara.", let: "mengizinkan", until: "sampai", ended: "sudah berakhir", left: (time) => `sisa ${time}`,
    revoke: "Cabut", revokeAll: "Cabut semua",
  },
);
export const NO_TEMPORARY = SAY("en").none;

interface Props {
  overlays: Overlay[];
  /** Hides the buttons (read-only dashboard, or the sleep card's preview). */
  readOnly: boolean;
  busy?: boolean;
  now?: number;
  onRevoke?: (o: Overlay) => void;
  onRevokeAll?: () => void;
}

/** Temporary permissions, one line each: who let which agent do what, until when, with Revoke (and Revoke all) unless read-only. */
export function TemporaryList({ overlays, readOnly, busy = false, now, onRevoke, onRevokeAll }: Props) {
  const manager = useManagerLabel();
  const t = SAY();
  if (!overlays.length) return <p className="text-sm text-muted-foreground">{t.none}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul className="flex flex-col gap-1">
        {overlays.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 break-words">
              {startCap(byLabel(o.by, manager))} {t.let} <strong>{o.row}</strong> {capVerb(o.cap)} {t.until}{" "}
              <time dateTime={o.until} title={fmtTime(o.until)} className="tabular-nums">{clock(o.until)}</time>
              <span className="text-muted-foreground"> ({isOver(o.until, now) ? t.ended : t.left(timeLeft(o.until, now))})</span>
              {o.reason && <span className="block text-xs text-muted-foreground">{o.reason}</span>}
            </span>
            {!readOnly && <Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onRevoke?.(o)}>{t.revoke}</Button>}
          </li>
        ))}
      </ul>
      {!readOnly && overlays.length > 1 && <div><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={onRevokeAll}>{t.revokeAll}</Button></div>}
    </div>
  );
}
