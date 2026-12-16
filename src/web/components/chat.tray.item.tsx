import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { badgeOf, STATUS_WORDS, type TrayItem, type TrayStatus } from "@/lib/chat.tray.ts";
import { cn } from "@/lib/cn.ts";

/** The tooltip and name of an item's X: it ends the view, never the manager. */
export const CLOSE_LABEL = "Close view: the manager keeps working";

const DOT: Record<TrayStatus, string> = { working: "bg-tone-info-fg", needs: "bg-tone-warning-fg motion-safe:animate-pulse", idle: "bg-tone-success-fg" };

/** The status dot (a needs-you dot pulses; the words are in the button's name, so the dot is decoration). */
export function StatusDot({ status, className }: { status: TrayStatus; className?: string }) {
  return <span aria-hidden data-status={status} className={cn("size-2 flex-none rounded-full", DOT[status], className)} />;
}

/** "Needs you" or "New" next to the name; absent when there is nothing to tell. */
export function TrayBadge({ item }: { item: Pick<TrayItem, "status" | "unread"> }) {
  const text = badgeOf(item);
  return text ? <span data-badge={item.status === "needs" ? "needs" : "new"} className={cn("flex-none rounded-full px-1.5 text-[11px] font-medium", item.status === "needs" ? "bg-tone-warning-bg text-tone-warning-fg" : "bg-tone-info-bg text-tone-info-fg")}>{text}</span> : null;
}

/** The name a screen reader gets for an item's restore button. */
export const restoreName = (i: TrayItem): string => `Restore ${i.title}, ${STATUS_WORDS[i.status]}${badgeOf(i) && i.status !== "needs" ? `, ${badgeOf(i)}` : ""}, ${i.where}`;

interface Props { item: TrayItem; onRestore: () => void; onClose: () => void; className?: string }

/**
 * One minimized chat: status dot, name and badge, "machine · project" and the last activity on one line each. The big button
 * restores it; the X closes the view only (the manager keeps working).
 */
export function TrayItemView({ item, onRestore, onClose, className }: Props) {
  return (
    <div role="group" aria-label={item.title} data-tray-item={item.id} className={cn("flex min-w-0 items-stretch rounded-lg border bg-card text-card-foreground shadow-xs", item.status === "needs" && "border-tone-warning-border", className)}>
      <button type="button" data-tray-restore={item.id} aria-label={restoreName(item)} onClick={onRestore}
        className="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-l-lg px-3 py-1.5 text-left hover:bg-accent focus-ring-inset">
        <span className="flex min-w-0 items-center gap-2">
          <StatusDot status={item.status} />
          <Truncate className="min-w-0 flex-1 text-sm font-medium">{item.title}</Truncate>
          <TrayBadge item={item} />
        </span>
        <Truncate className="text-xs text-muted-foreground">{item.where}</Truncate>
        <Truncate className="text-xs text-muted-foreground">{item.line}</Truncate>
      </button>
      <IconButton label={CLOSE_LABEL} onClick={onClose} className="size-8 flex-none self-center max-sm:size-11"><X aria-hidden className="size-4" /></IconButton>
    </div>
  );
}
