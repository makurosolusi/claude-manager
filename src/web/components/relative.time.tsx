import { fmtRelative, fmtTime } from "@/lib/format.ts";
import { useNow } from "@/lib/now.ts";
import { stampOf, stampText } from "@/lib/stamp.ts";

/** When something happened; "—" when unknown. With `clock` it shows "11:22 · 5m ago", in a tight row the age alone, with the full date and time on hover and in the label. Ticks via the shared `useNow`. */
export function RelativeTime({ iso, clock }: { iso: string | null; clock?: boolean }) {
  const now = useNow();
  const stamp = stampOf(iso, now);
  if (!stamp) return <span className="text-fg-subtle">—</span>;
  return (
    <time dateTime={iso!} title={fmtTime(iso)} aria-label={clock || !stamp.age ? undefined : `${fmtTime(iso)} · ${stamp.age}`} className="whitespace-nowrap tabular-nums">
      {clock ? stampText(stamp) : fmtRelative(iso, now)}
    </time>
  );
}
