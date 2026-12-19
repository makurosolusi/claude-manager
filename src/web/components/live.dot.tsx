import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";

/** Tone of a live dot (T-563 §2): live = info, due or needs you = warning, failed = danger, done = success, idle = neutral. */
export type LiveTone = "info" | "warning" | "danger" | "success" | "neutral";

export interface LiveDotProps {
  tone?: LiveTone;
  /** Spoken state ("Running"); the dot itself is decorative. */
  label: string;
  /** Pulse ring for something happening right now; off under reduced motion. Default on for `info`. */
  pulse?: boolean;
  className?: string;
}

/** A small status dot with a motion-safe ping and sr-only text. */
export function LiveDot({ tone = "info", label, pulse = tone === "info", className }: LiveDotProps) {
  const dot = TONE_CLASSES[tone].dot;
  return (
    <span className={cn("relative inline-flex size-2 shrink-0", className)}>
      {pulse && <span aria-hidden className={cn("absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping motion-reduce:hidden", dot)} />}
      <span aria-hidden className={cn("relative inline-flex size-2 rounded-full", dot)} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
