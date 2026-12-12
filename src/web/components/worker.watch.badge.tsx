import { AlertTriangle, Hourglass, ShieldAlert, ShieldCheck, ShieldQuestion, Users } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import type { WorkerView } from "../../host/workers.types.ts";

/** Elapsed past this multiple of the expected time reads red; past 1x, amber. */
export const OVERTIME_RED_FACTOR = 2;

/** Tone of "elapsed / expected": none until it is over, amber over, red over twice. */
export function timeTone(elapsedMin: number, expectedMin: number): ToneKey {
  if (expectedMin <= 0 || elapsedMin <= expectedMin) return "neutral";
  return elapsedMin > expectedMin * OVERTIME_RED_FACTOR ? "danger" : "warning";
}

/** The chip a report's one-line verify label shows: ok, needs (clear it) or contradicted (the transcript says otherwise). */
export function verifyChip(label: string): { text: "ok" | "needs" | "contradicted"; tone: ToneKey } {
  if (/contradicted/i.test(label)) return { text: "contradicted", tone: "danger" };
  if (/\b(needs|unchecked|unverified|untraced)\b/i.test(label)) return { text: "needs", tone: "warning" };
  return { text: "ok", tone: "success" };
}

/** An alert the ladder took to the owner names the owner in its text. */
export const isEscalated = (alert: string): boolean => /\bowner\b/i.test(alert);

const VERIFY_ICON = { ok: ShieldCheck, needs: ShieldQuestion, contradicted: ShieldAlert } as const;

/** Supervision of one worker (a finished one keeps only the verify chip): elapsed/expected, the red alert with its text, "owner", who it waits on, and the verify chip. Renders nothing when the host reported none of it. */
export function WatchBadges({ w, live }: { w: WorkerView; live: boolean }) {
  const timed = live && w.elapsedMin !== undefined && w.expectedMin !== undefined;
  const alert = live ? w.alert : undefined;
  const waitsOn = live ? w.waitsOn : undefined;
  if (!timed && !alert && !waitsOn && !w.verify) return null;
  const chip = w.verify ? verifyChip(w.verify) : null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {timed && (
        <ToneBadge tone={timeTone(w.elapsedMin!, w.expectedMin!)} icon={Hourglass}>
          {w.elapsedMin} / {w.expectedMin} min
        </ToneBadge>
      )}
      {alert && <ToneBadge tone="danger" icon={AlertTriangle} className="max-w-full">{alert}</ToneBadge>}
      {alert && isEscalated(alert) && <ToneBadge tone="danger">owner</ToneBadge>}
      {waitsOn && <ToneBadge tone="neutral" icon={Users}>waits on {waitsOn}</ToneBadge>}
      {chip && w.verify && (
        <span title={w.verify}>
          <ToneBadge tone={chip.tone} icon={VERIFY_ICON[chip.text]}>{chip.text}</ToneBadge>
        </span>
      )}
    </span>
  );
}
