import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { Toast } from "@/components/toaster.tsx";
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

/** What the panel's toast says: `tone` defaults to a self-closing success; other tones stay until closed, with an optional `action` button. */
export interface ToastSpec { text: ReactNode; tone?: "success" | "danger" | "warning" | "info"; action?: { label: string; onClick: () => void }; /** A second button, after `action`. */ also?: { label: string; onClick: () => void } }

/** One toast in the shared stack; a success closes itself, a problem stays until it is closed. */
export function PanelToast({ text, tone = "success", action, also, onClose }: Partial<ToastSpec> & { onClose: () => void }) {
  if (!text) return null;
  return (
    <Toast tone={tone} onClose={onClose} autoDismissMs={tone === "success" ? TOAST_MS : undefined}>
      {text}
      <div className="flex gap-3">
        {[action, also].map((a) => a && <button key={a.label} type="button" onClick={() => { a.onClick(); onClose(); }} className="mt-1 rounded font-medium underline outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{a.label}</button>)}
      </div>
    </Toast>
  );
}
