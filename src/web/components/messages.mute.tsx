import { Select } from "@/components/ui/select.tsx";
import { MUTE_CHOICES, type MuteFor } from "@/lib/peers.client.ts";

/** A mute that ends later than this is shown as "forever" (the server stores the largest number for it). */
const FOREVER_MS = 10 * 365 * 86_400_000;
const HOUR = 3_600_000;

/** What the mute still does, in words: "Muted for 7 h", "Muted forever", or null when it is off. */
export function muteLine(mutedUntil: number | null | undefined, now: number): string | null {
  if (mutedUntil == null || mutedUntil <= now) return null;
  const left = mutedUntil - now;
  if (left > FOREVER_MS) return "Muted forever";
  return left < HOUR ? `Muted for ${Math.max(1, Math.round(left / 60_000))} min` : left < 24 * HOUR ? `Muted for ${Math.round(left / HOUR)} h` : `Muted for ${Math.round(left / (24 * HOUR))} d`;
}

/** The value the select shows for a mute that is already running (the nearest choice, since only the end time is stored). */
const current = (mutedUntil: number | null | undefined, now: number): MuteFor | "" => {
  if (mutedUntil == null || mutedUntil <= now) return "off";
  return mutedUntil - now > FOREVER_MS ? "forever" : "";
};

/**
 * Mute for a contact or a thread: no sound and no Telegram, the messages still wait for review. Off (with `hint` as the reason) on a phone.
 * `name` says what is muted for screen readers ("Mute budi-mbp").
 */
export function MuteControl({ name, mutedUntil, now, hint, busy, onMute }: { name: string; mutedUntil: number | null | undefined; now: number; hint?: string; busy?: boolean; onMute: (span: MuteFor) => void }) {
  const line = muteLine(mutedUntil, now);
  const value = current(mutedUntil, now);
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm" title={hint}>
      <Select label={`Mute ${name}`} value={value} disabled={busy || hint !== undefined} onChange={(e) => onMute(e.target.value as MuteFor)}>
        {value === "" && <option value="" disabled>{line}</option>}
        {MUTE_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.value === "off" ? c.label : `Mute ${c.label}`}</option>)}
      </Select>
      {line && <span className="text-muted-foreground">{line}</span>}
    </span>
  );
}
