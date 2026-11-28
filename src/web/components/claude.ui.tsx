import type { ReactNode } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ApiState } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";

/** Table scaffolding shared by every Claude tab; wrapped so wide rows scroll inside the card, never the page. */
export const TABLE = "w-full min-w-[32rem] text-left text-sm";
export const TH = "px-2 py-1.5 text-xs font-medium text-muted-foreground";
export const TD = "px-2 py-2 align-top";
/** 44px tap target on phones. */
export const TAP = "max-sm:min-h-11";

/** Horizontal-scroll wrapper for a table. */
export const Scroll = ({ children }: { children: ReactNode }) => <div className="overflow-x-auto">{children}</div>;

/** Native-style switch (same look as the Policy page ones); callers only render it when the viewer may write. */
export function Switch({ on, label, busy, onToggle }: { on: boolean; label: string; busy?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={onToggle}
      className={cn("relative h-5 w-9 shrink-0 rounded-full border outline-hidden transition-colors focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50 max-sm:my-3 max-sm:before:absolute max-sm:before:-inset-x-2 max-sm:before:-inset-y-3", on ? "bg-tone-success border-tone-success" : "bg-muted")}
    >
      <span aria-hidden className={cn("absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background shadow-xs transition-transform", on && "translate-x-4")} />
    </button>
  );
}

/** Empty-state line. */
export const Empty = ({ children }: { children: ReactNode }) => <p className="py-4 text-sm text-muted-foreground">{children}</p>;

/** Last write result as a NoticeBar; a stale-file failure also offers Reload. */
export function ClaudeNotice({ notice, onClose, onReload }: { notice: { tone: "success" | "danger"; text: string; reload: boolean } | null; onClose: () => void; onReload: () => void }) {
  if (!notice) return null;
  return (
    <NoticeBar tone={notice.tone} onClose={onClose}>
      <span className="flex flex-wrap items-center gap-2">
        {notice.text}
        {notice.reload && <Button size="xs" variant="outline" onClick={() => { onClose(); onReload(); }} className={TAP}>Reload</Button>}
      </span>
    </NoticeBar>
  );
}

/** Loading and failure states of one tab's fetch; renders `children(data)` once data is there. */
export function Async<T>({ state, what, reload, children }: { state: ApiState<T>; what: string; reload: () => void; children: (data: T) => ReactNode }) {
  if (state.error && state.data === undefined) {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
        Couldn't load {what}. {state.error.message}
        <Button size="xs" variant="outline" onClick={reload} className={TAP}>Retry</Button>
      </p>
    );
  }
  if (state.data === undefined) return <p role="status" className="py-4 text-sm text-muted-foreground">Loading…</p>;
  return <>{children(state.data)}</>;
}
