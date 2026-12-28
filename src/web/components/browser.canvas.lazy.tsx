import { useEffect, type JSX } from "react";
import type { BrowserCanvasProps } from "@/components/browser.canvas.tsx";
import { cn } from "@/lib/cn.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { decoderFor, runsOutside, viewStatus, viewStatusLabel, type ViewStatus } from "@/lib/use.browser.canvas.ts";

// A browser's live picture, whose code is downloaded when needed. Until it is here the box shows what the canvas itself shows before
// its first picture, so nothing moves when it takes over.

const CHIP: Record<ViewStatus, string> = {
  live: "bg-tone-success-bg text-tone-success-fg", idle: "bg-muted text-muted-foreground", connecting: "bg-muted text-muted-foreground",
  reconnecting: "bg-tone-warning-bg text-tone-warning-fg", ended: "bg-tone-danger-bg text-tone-danger-fg",
};

/** The chip names a problem with the picture (connecting, reconnecting, ended). "Live" and "Idle" only said whether frames were arriving on a still page, which contradicted the status pill, so the pill alone says what the agent is doing. */
export const showChip = (status: ViewStatus): boolean => status !== "live" && status !== "idle";

export const canvasBox = (stage: boolean, className?: string): string => cn("relative flex size-full items-center justify-center overflow-hidden", stage && "bg-black", className);

export function CanvasPlaceholder({ status, id, children }: { status: ViewStatus; id: string; children: string }) {
  return runsOutside(status, id) ? null : <span className="text-xs text-muted-foreground">{children}</span>;
}

export function CanvasChip({ status, id, title }: { status: ViewStatus; id: string; title?: string }) {
  if (!showChip(status)) return null;
  return <span role="status" title={title} className={cn("rounded px-1.5 py-0.5 text-[11px] font-medium", runsOutside(status, id) ? "bg-black/60 text-white" : CHIP[status])}>{viewStatusLabel(status, id)}</span>;
}

/** The canvas before its code. A still page sends one picture only, so this takes it (and answers it): the canvas starts with the decoder's last one. */
export function CanvasWaiting({ feed, id, connected, variant, placeholder, chip = true, className, problem }: BrowserCanvasProps & { problem: JSX.Element | null }) {
  useEffect(() => feed?.on("frame", (f) => { if (f.id === id) decoderFor(id).push(f, (seq) => void feed.ack(id, seq)); }), [feed, id]);
  const status = viewStatus({ connected, stream: feed?.state(id)?.stream ?? null, lastAt: null, now: Date.now() });
  return (
    <div className={canvasBox(variant === "stage", className)}>
      {/* A small picture sits inside a button, where another button cannot be. */}
      {problem && variant !== "thumb" ? <div className="rounded-md bg-background">{problem}</div> : <CanvasPlaceholder status={status} id={id}>{placeholder}</CanvasPlaceholder>}
      {chip && <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-1"><CanvasChip status={status} id={id} /></div>}
    </div>
  );
}

export const BrowserCanvas = lazyPage<BrowserCanvasProps>("BrowserCanvas", () => import("@/components/browser.canvas.tsx").then((m) => m.BrowserCanvas), { fallback: (props, problem) => <CanvasWaiting {...props} problem={problem} /> });
