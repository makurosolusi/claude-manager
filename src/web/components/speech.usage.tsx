import type { SpeechUsage } from "../../speech/speech.types.ts";
import { Coins, Volume2 } from "lucide-react";
import { Panel } from "@/components/panel.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { fmtInt, fmtUsd, plural } from "@/lib/format.ts";
import { fmtClock } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    heard: (n: number, clock: string) => `heard ${plural(n, "clip")} (${clock})`,
    spoke: (n: number, chars: number) => `spoke ${plural(n, "update")} (${fmtInt(chars)} characters)`,
    tookOver: (n: number) => `took over ${plural(n, "time")}`,
    none: "no successful calls", title: "Speech", total: (usd: string) => `${usd} total`,
  },
  {
    heard: (n, clock) => `mendengar ${fmtInt(n)} rekaman (${clock})`,
    spoke: (n, chars) => `membacakan ${fmtInt(n)} kabar (${fmtInt(chars)} karakter)`,
    tookOver: (n) => `mengambil alih ${fmtInt(n)} kali`,
    none: "belum ada panggilan yang berhasil", title: "Suara", total: (usd) => `total ${usd}`,
  },
);

type Row = SpeechUsage["providers"][number];

/** One provider's line in plain words: what it heard and said, and how often it took over from the one before it. */
export function speechLine(p: Row): string {
  const t = SAY();
  const parts: string[] = [];
  if (p.listen.n) parts.push(t.heard(p.listen.n, fmtClock(p.listen.seconds * 1000)));
  if (p.speak.n) parts.push(t.spoke(p.speak.n, p.speak.chars));
  if (p.fallbacks) parts.push(t.tookOver(p.fallbacks));
  return parts.join(" · ") || t.none;
}

/** Usage › Speech: listening and speaking per provider in the range; nothing at all when no provider was used. */
export function SpeechUsagePanel({ data }: { data: SpeechUsage | undefined }) {
  if (!data?.providers.length) return null;
  const t = SAY();
  return (
    <Panel icon={Volume2} title={t.title} action={<span className="inline-flex items-center gap-1 text-xs tabular-nums text-muted-foreground"><Coins aria-hidden className="size-3 shrink-0" />{t.total(fmtUsd(data.totalUsd))}</span>}>
      <ul className="flex flex-col gap-1 text-sm">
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
