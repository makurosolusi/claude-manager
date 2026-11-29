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

const STEPS: ReactNode[] = [
  <>Run <code className="font-mono">claude-manager install</code></>,
  <>Start Claude Code with <code className="font-mono">claude --agent manager</code></>,
  "Data appears here on its own",
];

/** First-run card: three steps shown when no usage has been recorded at all. */
function GettingStarted() {
  return (
    <section aria-labelledby="getting-started" className="rounded-lg border bg-card p-6 sm:p-8">
      <h2 id="getting-started" className="text-base font-semibold">Get started</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">No usage yet. Three steps and this page fills in.</p>
      <ol className="mt-4 flex flex-col gap-3 text-sm">
        {STEPS.map((s, i) => (
          <li key={i} className="flex items-start gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">{i + 1}</span>
            <span className="min-w-0 pt-0.5 break-words">{s}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Overview with no usage: header, policy banner host, then the getting-started steps (nothing recorded yet) or a note that other ranges may have data. */
export function OverviewEmpty({ header, tick, noUsageAtAll }: { header: ReactNode; tick: number; noUsageAtAll: boolean }) {
  return (
    <>
      {header}
      <PolicyBannerHost tick={tick} />
      {noUsageAtAll ? <GettingStarted /> : <p className="rounded-lg border bg-card p-12 text-center text-[13px] text-muted-foreground">No usage in this range. Try a longer range.</p>}
    </>
  );
}
