import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { TONE_CLASSES, type HueClasses, type ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";

// The picture is required; `icon={null}` only for a count, a version or a tag.
type Picture =
  | { icon: LucideIcon | null; /** Replaces the icon (e.g. an agent avatar). */ lead?: ReactNode }
  | { icon?: LucideIcon | null; lead: NonNullable<ReactNode> };

type ToneBadgeProps = Picture & {
  /** Semantic tone, used unless `hue` is given. */
  tone?: ToneKey;
  /** Explicit hue classes (family / role); overrides `tone`. */
  hue?: HueClasses;
  children: ReactNode;
  className?: string;
  /** On small screens let the label wrap onto more lines instead of truncating. */
  wrap?: boolean;
};

/** 20px badge: icon + label on a tinted fill (the hue's own, else a neutral one), no outline; colour is never the only cue. */
export function ToneBadge({ tone = "neutral", hue, icon: Icon, lead, children, className, wrap }: ToneBadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex h-5 max-w-full items-center gap-1 rounded-sm bg-foreground/[0.06] px-1.5 text-xs font-medium whitespace-nowrap",
        wrap && "max-sm:h-auto max-sm:min-h-5 max-sm:items-start max-sm:py-0.5 max-sm:whitespace-normal",
        (hue ?? TONE_CLASSES[tone]).badge,
        className,
      )}
    >
      {lead ?? (Icon && <Icon aria-hidden className="size-3.5 shrink-0" />)}
      <span className={wrap ? "truncate max-sm:overflow-visible max-sm:whitespace-normal max-sm:break-words" : "truncate"} title={typeof children === "string" ? children : undefined}>{children}</span>
    </span>
  );
}
