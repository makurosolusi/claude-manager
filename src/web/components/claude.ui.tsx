import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ApiState } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { failed: (what: string, why: string) => `Couldn't load ${what}. ${why}`, retry: "Retry", loading: "Loading…", reload: "Reload" },
  { failed: (what: string, why: string) => `Gagal memuat ${what}. ${why}`, retry: "Coba lagi", loading: "Memuat…", reload: "Muat ulang" },
);

/** Table scaffolding shared by every Claude tab;wrapped so wide rows scroll inside the card, never the page. */
export const TABLE = "w-full min-w-[32rem] text-left text-sm";
export const TH = "px-2 py-1.5 text-xs font-medium text-muted-foreground";
export const TD = "px-2 py-2 align-top";
/** 44px tap target on phones. */
export const TAP = "max-sm:min-h-11 max-sm:min-w-11";

/** Horizontal-scroll wrapper for a table. */
export const Scroll = ({ children }: { children: ReactNode }) => <div className="overflow-x-auto">{children}</div>;

/** Native-style switch (same look as the Policy page ones); callers only render it when the viewer may write. */
export function Switch({ on, label, busy, title, onToggle }: { on: boolean; label: string; busy?: boolean; title?: string; onToggle: () => void }) {
  return (
    // The button is the 44px hit area on phones; the visible track sits centred inside it.
    <button
      type="button" role="switch" aria-checked={on} aria-label={label} disabled={busy} title={title} onClick={onToggle}
      className="group flex shrink-0 items-center justify-center outline-hidden disabled:opacity-50 max-sm:size-11"
    >
      <span className={cn("relative block h-5 w-9 rounded-full border transition-colors group-focus-visible:outline-2 group-focus-visible:outline-solid group-focus-visible:outline-ring", on ? "bg-tone-success border-tone-success" : "bg-muted")}>
        <span aria-hidden className={cn("absolute top-0.5 left-0.5 size-3.5 rounded-full bg-background shadow-xs transition-transform", on && "translate-x-4")} />
      </span>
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
        {notice.reload && <Button size="xs" variant="outline" onClick={() => { onClose(); onReload(); }} className={TAP}>{SAY().reload}</Button>}
      </span>
    </NoticeBar>
  );
}

/** A failed load: icon, what went wrong and Retry. */
export function LoadFailed({ message, onRetry, busy }: { message: string; onRetry?: () => void; busy?: boolean }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md bg-tone-danger-bg p-3 text-sm text-tone-danger-fg">
      <TriangleAlert aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry && <Button size="xs" variant="outline" disabled={busy} onClick={onRetry} className={TAP}>{SAY().retry}</Button>}
    </div>
  );
}

/** Loading and failure states of one tab's fetch; renders `children(data)` once data is there. */
export function Async<T>({ state, what, reload, children }: { state: ApiState<T>; what: string; reload: () => void; children: (data: T) => ReactNode }) {
  if (state.error && state.data === undefined) {
    return <LoadFailed message={SAY().failed(what, state.error.message)} onRetry={reload} />;
  }
  if (state.data === undefined) return <p role="status" className="py-4 text-sm text-muted-foreground">{SAY().loading}</p>;
  return <>{children(state.data)}</>;
}
