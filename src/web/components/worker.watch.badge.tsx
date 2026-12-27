import { AlertTriangle, Coins, Eye, Hourglass, ShieldAlert, ShieldCheck, ShieldQuestion, Users } from "lucide-react";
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

/** Tone of "used / budget" work tokens: none under budget, amber over, red over twice. */
export const budgetTone = (used: number, budget: number): ToneKey => (budget <= 0 || used < budget ? "neutral" : used >= budget * OVERTIME_RED_FACTOR ? "danger" : "warning");

/** "412k" or "1.2M" for the row. */
export const tokenLabel = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : `${Math.round(n / 1000)}k`);

/** The chip a report's one-line verify label shows: ok, needs (clear it) or contradicted (the transcript says otherwise). */
export function verifyChip(label: string): { text: "ok" | "needs" | "contradicted"; tone: ToneKey } {
  if (/contradicted/i.test(label)) return { text: "contradicted", tone: "danger" };
  if (/\b(needs|unchecked|unverified|untraced)\b/i.test(label)) return { text: "needs", tone: "warning" };
  return { text: "ok", tone: "success" };
}

const VERIFY_ICON = { ok: ShieldCheck, needs: ShieldQuestion, contradicted: ShieldAlert } as const;

/** Supervision of one worker (a finished one keeps only the verify chip): elapsed/expected, the red alert with its text, "owner", who it waits on, and the verify chip. Renders nothing when the host reported none of it. */
export function WatchBadges({ w, live }: { w: WorkerView; live: boolean }) {
  const timed = live && w.elapsedMin !== undefined && w.expectedMin !== undefined;
  const alert = live ? w.alert : undefined;
  const waitsOn = live ? w.waitsOn : undefined;
  const spent = live && w.workUsed !== undefined && w.workBudget !== undefined;
  const warnings = w.warnings ?? [];
  if (!timed && !spent && !alert && !waitsOn && !w.verify && !warnings.length) return null;
  const chip = w.verify ? verifyChip(w.verify) : null;
  return (
    <span className="flex flex-wrap items-center gap-1">
      {timed && (
        <ToneBadge tone={timeTone(w.elapsedMin!, w.expectedMin!)} icon={Hourglass}>
          {w.elapsedMin} / {w.expectedMin} min
        </ToneBadge>
      )}
      {spent && (
        <ToneBadge tone={budgetTone(w.workUsed!, w.workBudget!)} icon={Coins}>
          {tokenLabel(w.workUsed!)} / {tokenLabel(w.workBudget!)}
        </ToneBadge>
      )}
      {warnings.map((text) => <ToneBadge key={text} tone="warning" icon={AlertTriangle} className="max-w-full">{text}</ToneBadge>)}
      {alert && <ToneBadge tone="danger" icon={AlertTriangle} className="max-w-full">{alert}</ToneBadge>}
      {alert && w.escalated && <ToneBadge tone="danger" icon={Eye}>owner</ToneBadge>}
      {waitsOn && <ToneBadge tone="neutral" icon={Users}>waits on {waitsOn}</ToneBadge>}
      {chip && w.verify && (
        <span title={w.verify}>
          <ToneBadge tone={chip.tone} icon={VERIFY_ICON[chip.text]}>{chip.text}</ToneBadge>
        </span>
      )}
    </span>
  );
}
