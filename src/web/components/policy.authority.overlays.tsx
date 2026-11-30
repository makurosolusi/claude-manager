import { Button } from "@/components/ui/button.tsx";
import { byLabel, clock, timeLeft } from "@/lib/authority.client.ts";
import { CAP_VERB } from "@/lib/protection.text.ts";
import type { Overlay } from "../../policy/policy.overlays.ts";

const BTN = "min-h-11 sm:min-h-0";
export const NO_TEMPORARY = "No temporary permissions right now.";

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
  if (!overlays.length) return <p className="text-sm text-muted-foreground">{NO_TEMPORARY}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul className="flex flex-col divide-y">
        {overlays.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0 break-words">
              {byLabel(o.by)} let <strong>{o.row}</strong> {CAP_VERB[o.cap]} until{" "}
              <time dateTime={o.until} title={new Date(o.until).toLocaleString()} className="tabular-nums">{clock(o.until)}</time>
              <span className="text-muted-foreground"> ({timeLeft(o.until, now) === "expired" ? "ended" : `${timeLeft(o.until, now)} left`})</span>
              {o.reason && <span className="block text-xs text-muted-foreground">{o.reason}</span>}
            </span>
            {!readOnly && <Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onRevoke?.(o)}>Revoke</Button>}
          </li>
        ))}
      </ul>
      {!readOnly && overlays.length > 1 && <div><Button size="sm" variant="outline" className={BTN} disabled={busy} onClick={onRevokeAll}>Revoke all</Button></div>}
    </div>
  );
}
