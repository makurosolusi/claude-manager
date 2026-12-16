import { cn } from "@/lib/cn.ts";

const WIDTHS = ["w-2/3", "w-1/2", "w-5/6", "w-3/5", "w-3/4", "w-2/5"];

/** One grey placeholder shape; give it a size and radius with `className`. Pulses unless the user asked for less motion. */
export function SkeletonBar({ className }: { className?: string }) {
  return <span aria-hidden className={cn("block rounded bg-muted motion-safe:animate-pulse", className)} />;
}

/** Grey placeholder lines while something loads; announced once as a status, and still under reduced motion. */
export function Skeleton({ label, rows = 6, className }: { label: string; rows?: number; className?: string }) {
  return (
    <div role="status" aria-busy className={cn("flex flex-col gap-2.5 p-3", className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => <SkeletonBar key={i} className={cn("h-3.5", WIDTHS[i % WIDTHS.length])} />)}
    </div>
  );
}
