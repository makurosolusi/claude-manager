// One verdict: is it fine, in one title and one line, and what to press.
import type { ReactNode } from "react";
import { CircleCheck, CircleDashed, CircleHelp, Eye, OctagonAlert, TriangleAlert } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";

/** `info`: somebody else is looking at it; nothing is asked of the reader. */
export type VerdictLevel = "good" | "info" | "warn" | "bad" | "unknown";

export interface VerdictLineProps {
  level: VerdictLevel;
  title: string;
  /** The rest of the sentence; pieces joined by " · " may be empty. */
  line: string;
  /** What to press. */
  action?: ReactNode;
  /** `line` sits under a page title (a span, small); `card` heads a big card (h2 and a large icon). */
  size?: "line" | "card";
  /** Still being checked: the looking mark stands in the icon's place. */
  busy?: boolean;
}

const TONE = { good: "success", info: "info", warn: "warning", bad: "danger", unknown: "neutral" } as const;
const ICON = { good: CircleCheck, info: Eye, warn: TriangleAlert, bad: OctagonAlert, unknown: CircleDashed };

export function VerdictLine({ level, title, line, action, size = "line", busy }: VerdictLineProps) {
  if (size === "card") {
    const Icon = level === "unknown" ? CircleHelp : ICON[level];
    return (
      <div className="flex min-w-0 items-start gap-3">
        {busy
          ? <ActMark act="look" size={28} className={cn("mt-0.5", TONE_CLASSES.neutral.text)} />
          : <Icon aria-hidden className={cn("mt-0.5 size-7 shrink-0", TONE_CLASSES[TONE[level]].text)} />}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-lg font-semibold text-foreground">{title}</h2>
            <p className="text-sm text-muted-foreground" role="status">{line}</p>
          </div>
          {action}
        </div>
      </div>
    );
  }
  const Icon = ICON[level];
  const tone = level === "unknown" ? undefined : TONE_CLASSES[TONE[level]].text;
  const loud = level === "warn" || level === "bad";
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex min-w-0 items-start gap-2">
        {busy
          ? <ActMark act="look" className={cn("mt-0.5", TONE_CLASSES.neutral.text)} />
          : <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", tone)} />}
        <span className="min-w-0 break-words">
          <span className={cn(loud && ["font-medium", tone])}>{title}</span>
          {/* A no-break space ties each dot to the piece before it, so no line starts with one. */}
          {line && line.split(" · ").map((piece) => ` · ${piece}`).join("")}
        </span>
      </span>
      {action}
    </span>
  );
}
