import { ArrowLeft } from "lucide-react";
import type { StepRow } from "../../server/browser.steps.ts";
import { BrowserSteps } from "@/components/browser.steps.tsx";
import { counts, problems, whenText, type Listed } from "@/components/browser.history.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { useApi } from "@/lib/api.client.ts";
import { fmtDuration } from "@/lib/format.ts";

/** Where one session's saved steps are read (src/server/browser.history.api.ts). */
export const historyUrl = (id: string) => `/api/browser/history/${encodeURIComponent(id)}`;

/** One session opened from the list: who and when, what went wrong, and its steps with their pictures. Below `lg` it is a view of its own, with Back to the list. */
export function HistoryDetail({ session, onBack }: { session: Listed; onBack: () => void }) {
  const { data, error, loading } = useApi<{ rows: StepRow[] }>(historyUrl(session.id));
  const bad = problems(session);
  return (
    <section aria-label="Session steps" className="flex min-w-0 flex-col gap-3">
      <Button size="sm" variant="outline" onClick={onBack} className="w-fit lg:hidden max-sm:min-h-11"><ArrowLeft aria-hidden />Back to sessions</Button>
      <header className="flex flex-col gap-0.5">
        <h3 className="text-sm font-semibold">{session.agent} <span className="font-normal text-muted-foreground">on {session.profile}</span></h3>
        <p className="text-xs text-muted-foreground">{whenText(session.firstTs)} · {fmtDuration(session.durationMs)} · {counts(session)}</p>
        {bad.length > 0 && <p className="text-xs font-medium text-tone-danger-fg">{bad.join(" · ")}</p>}
      </header>
      {error && !data ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load this history. {error.message}</p>
        : loading || !data ? <Skeleton label="Loading the steps" rows={5} />
        : <BrowserSteps rows={data.rows} />}
    </section>
  );
}
