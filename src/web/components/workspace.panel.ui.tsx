import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { cn } from "@/lib/cn.ts";

/** How long a "Saved" / "Uploaded" / "Undone" toast stays. */
const TOAST_MS = 3000;

/** A ghost icon button whose label is also its tooltip; 44 px on phones. `hint` adds a shortcut to the tooltip. */
export function IconButton({ label, hint, side = "bottom", className, children, ...rest }: { label: string; hint?: string; side?: "top" | "bottom" } & ComponentProps<"button">) {
  return (
    <Tooltip side={side} content={hint ? <>{label} <kbd className="ml-1 text-muted-foreground">{hint}</kbd></> : label}>
      <Button type="button" size="icon-sm" variant="ghost" aria-label={label} className={cn("size-7 text-muted-foreground hover:text-foreground max-sm:size-11", className)} {...rest}>{children}</Button>
    </Tooltip>
  );
}

/** Grey placeholder lines while something loads; still under reduced motion. */
export function Skeleton({ label, rows = 6, className }: { label: string; rows?: number; className?: string }) {
  const widths = ["w-2/3", "w-1/2", "w-5/6", "w-3/5", "w-3/4", "w-2/5"];
  return (
    <div role="status" aria-busy className={cn("flex flex-col gap-2.5 p-3", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => <div key={i} className={`h-3.5 rounded bg-muted motion-safe:animate-pulse ${widths[i % widths.length]}`} />)}
    </div>
  );
}

/** One short confirmation floating at the bottom of the panel; it closes itself. */
export function PanelToast({ text, onClose }: { text: ReactNode; onClose: () => void }) {
  if (!text) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex justify-center [&>div]:pointer-events-auto [&>div]:bg-card [&>div]:shadow-lg">
      <NoticeBar tone="success" onClose={onClose} autoDismissMs={TOAST_MS}>{text}</NoticeBar>
    </div>
  );
}
