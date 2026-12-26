import type { ReactNode } from "react";
import { OverviewError } from "@/components/overview.error.tsx";
import { SleepBanner } from "@/components/sleep.banner.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { hashHref } from "@/lib/hash.route.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

/** Overview when the first load failed: header plus the retry error. */
export function OverviewFailed({ header, message, onRetry }: { header: ReactNode; message: string; onRetry: () => void }) {
  return (
    <>
      {header}
      <OverviewError message={message} onRetry={onRetry} />
    </>
  );
}

const SAY = words(
  {
    project: "Open a project in Workspace", ask: "Ask for something in a chat", appears: "The numbers appear here on their own", workspace: "Open Workspace",
    start: "Get started", none: "No usage yet. Three steps and this page fills in.", emptyTitle: "No usage in this range", emptyLine: "Try a longer range in the picker above.",
  },
  {
    project: "Buka sebuah proyek di Workspace", ask: "Minta sesuatu di chat", appears: "Angkanya muncul sendiri di sini", workspace: "Buka Workspace",
    start: "Mulai", none: "Belum ada pemakaian. Tiga langkah, lalu halaman ini terisi.", emptyTitle: "Tidak ada pemakaian di periode ini", emptyLine: "Coba periode yang lebih panjang di pilihan di atas.",
  },
);

/** First-run card: three steps shown when no usage has been recorded at all. */
function GettingStarted() {
  const t = SAY();
  const steps = [t.project, t.ask, t.appears];
  return (
    <section aria-labelledby="getting-started" className="rounded-lg border bg-card p-6 sm:p-8">
      <h2 id="getting-started" className="text-base font-semibold">{t.start}</h2>
      <p className="mt-1 text-[13px] text-muted-foreground">{t.none}</p>
      <ol className="mt-4 flex flex-col gap-3 text-sm">
        {steps.map((s, i) => (
          <li key={i} className="flex items-start gap-3">
            <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium tabular-nums">{i + 1}</span>
            <span className="min-w-0 pt-0.5 break-words">{s}</span>
          </li>
        ))}
      </ol>
      <a href={hashHref("/workspace")} className={buttonVariants({ size: "sm", className: "mt-5 max-sm:min-h-11" })}>{t.workspace}</a>
    </section>
  );
}

/** Overview with no usage: header, sleep banner, then the getting-started steps (nothing recorded yet) or a note that other ranges may have data. */
export function OverviewEmpty({ header, tick, noUsageAtAll }: { header: ReactNode; tick: number; noUsageAtAll: boolean }) {
  return (
    <>
      {header}
      <SleepBanner tick={tick} />
      {noUsageAtAll ? <GettingStarted /> : <EmptyState icon={NAV_ICON.overview} title={SAY().emptyTitle} line={SAY().emptyLine} />}
    </>
  );
}
