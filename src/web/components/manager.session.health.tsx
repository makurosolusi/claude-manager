import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import type { HealthItem } from "../../server/managers.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { runHealthAction, type HealthHandlers } from "@/lib/health.action.ts";

const SEVERITY = {
  info: { tone: "info", icon: Info },
  warn: { tone: "warning", icon: TriangleAlert },
  error: { tone: "danger", icon: CircleAlert },
} as const;

/** The text keeps a readable basis: with `flex-1` (basis 0) it never wrapped below the action and shrank to one character a line. */
export const MESSAGE = "min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]";

/** Verbs `runHealthAction` runs; any other warning without a link shows its message only. */
const HOST_VERBS = ["recover", "continue", "checkpoint"];

/** The one control a warning gets: a host call, a dashboard link, or a CLI hint. */
function PrimaryAction({ item, readOnly, busy, handlers }: { item: HealthItem; readOnly: boolean; busy: boolean; handlers: HealthHandlers }) {
  const a = item.primaryAction;
  if (item.link && "cli" in item.link) {
    return <span className="text-xs">Run <code className="rounded-sm bg-muted px-1 font-mono">{item.link.cli}</code></span>;
  }
  if (item.link) {
    return (
      <a href={item.link.href} className="inline-flex min-h-8 items-center rounded-md border bg-background px-3 text-xs font-medium outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">
        {a.label}
      </a>
    );
  }
  if (readOnly || !HOST_VERBS.includes(a.verb)) return null;
  return <Button size="sm" variant="outline" disabled={busy} onClick={() => runHealthAction(a, handlers)} className="max-sm:min-h-11">{a.label}</Button>;
}

interface Props {
  health: HealthItem[];
  readOnly: boolean;
  busy: boolean;
  handlers: HealthHandlers;
}

/** Health warnings under the header (spec §7.5), each with its one primary action. */
export function HealthStrip({ health, readOnly, busy, handlers }: Props) {
  if (health.length === 0) return null;
  return (
    <ul aria-label="Health" className="flex flex-col gap-1.5 border-b px-3 py-2 sm:px-4">
      {health.map((h) => {
        const s = SEVERITY[h.severity];
        return (
          <li key={h.code} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-md border px-3 py-1.5 text-sm", TONE_CLASSES[s.tone].badge)}>
            <s.icon aria-hidden className="size-4 shrink-0" />
            <span className={MESSAGE}>{h.message}</span>
            <PrimaryAction item={h} readOnly={readOnly} busy={busy} handlers={handlers} />
          </li>
        );
      })}
    </ul>
  );
}
