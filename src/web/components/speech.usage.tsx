import type { SpeechUsage } from "../../speech/speech.types.ts";
import { Panel } from "@/components/panel.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import { fmtClock } from "@/lib/mic.record.ts";

type Row = SpeechUsage["providers"][number];

/** One provider's line in plain words: what it heard and said, and how often it took over from the one before it. */
export function speechLine(p: Row): string {
  const parts: string[] = [];
  if (p.listen.n) parts.push(`heard ${plural(p.listen.n, "clip")} (${fmtClock(p.listen.seconds * 1000)})`);
  if (p.speak.n) parts.push(`spoke ${plural(p.speak.n, "update")} (${fmtInt(p.speak.chars)} characters)`);
  if (p.fallbacks) parts.push(`took over ${plural(p.fallbacks, "time")}`);
  return parts.join(" · ") || "no successful calls";
}

/** Usage › Speech: listening and speaking per provider in the range; nothing at all when no provider was used. */
export function SpeechUsagePanel({ data }: { data: SpeechUsage | undefined }) {
  if (!data?.providers.length) return null;
  return (
    <Panel title="Speech" action={<span className="text-xs tabular-nums text-muted-foreground">{fmtUsd(data.totalUsd)} total</span>}>
      <ul className="flex flex-col divide-y text-sm">
        {data.providers.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
            <span className="min-w-0">
              <span className="font-medium">{p.name}</span>
              <span className="block text-xs text-muted-foreground">{speechLine(p)}</span>
            </span>
            <CostCell usd={p.usd} unpriced={p.unpriced} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
