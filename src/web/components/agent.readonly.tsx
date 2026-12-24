import { Lock, TriangleAlert } from "lucide-react";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { readOnlyReason } from "@/lib/agent.write.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { badge: "Read-only", checkFailed: "Couldn't check edit permissions", retry: "Retry" },
  { badge: "Hanya baca", checkFailed: "Tidak bisa memeriksa izin mengubah", retry: "Coba lagi" },
);

/** "Read-only" badge with the reason as tooltip and visible text. */
export function ReadOnlyBadge() {
  const reason = readOnlyReason();
  return (
    <span className="inline-flex flex-wrap items-center gap-2" title={reason}>
      <ToneBadge tone="warning" icon={Lock}>{SAY().badge}</ToneBadge>
      <span className="text-xs text-muted-foreground">{reason}</span>
    </span>
  );
}

/** Shown when `/api/session` could not be read: writes stay hidden, with a Retry. */
export function PermissionError({ onRetry }: { onRetry: () => void }) {
  return (
    <span role="alert" className="inline-flex flex-wrap items-center gap-2">
      <ToneBadge tone="danger" icon={TriangleAlert}>{SAY().checkFailed}</ToneBadge>
      <Button size="xs" variant="outline" onClick={onRetry}>{SAY().retry}</Button>
    </span>
  );
}
