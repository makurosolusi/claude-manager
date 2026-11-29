import type { ReactNode } from "react";
import { OverviewError } from "@/components/overview.error.tsx";
import { PolicyBannerHost } from "@/components/policy.banner.tsx";

/** Overview when the first load failed: header plus the retry error. */
export function OverviewFailed({ header, message, onRetry }: { header: ReactNode; message: string; onRetry: () => void }) {
  return (
    <>
      {header}
      <OverviewError message={message} onRetry={onRetry} />
    </>
  );
}

/** Overview for a range with no usage: header, policy banner host, empty note. */
export function OverviewEmpty({ header, tick }: { header: ReactNode; tick: number }) {
  return <>{header}<PolicyBannerHost tick={tick} /><p className="rounded-lg border bg-card p-12 text-center text-[13px] text-muted-foreground">No usage in this range. Try a wider range.</p></>;
}
