import { CentralHandoffs } from "@/components/central.handoffs.tsx";
import { CentralNewsList } from "@/components/central.news.tsx";
import { CentralProjects } from "@/components/central.projects.tsx";
import { NeedsSection } from "@/components/needs.list.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useCentralOverview, type OverviewState } from "@/lib/central.overview.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { useNeeds } from "@/lib/needs.store.ts";
import { useNow } from "@/lib/now.ts";
import type { NeedItem } from "../../needs/needs.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";

// The overview beside Central's chat (#490, docs/plans/central-page.md): what waits for him, the projects, the work handed out, the news.

const SAY = words(
  {
    loading: "Loading your projects…", error: "Your projects could not be loaded.", down: "Your projects can't be shown while the background service is off.",
    old: "This may be out of date: it could not be refreshed.", again: "Try again",
  },
  {
    loading: "Memuat proyek Anda…", error: "Proyek Anda tidak bisa dimuat.", down: "Proyek Anda tidak bisa ditampilkan selagi layanan latar belakang mati.",
    old: "Ini mungkin sudah lama: belum bisa diperbarui.", again: "Coba lagi",
  },
);

interface ViewProps {
  state: OverviewState;
  onRetry: () => void;
  rows: readonly ManagerRow[];
  needs: readonly NeedItem[];
  now: number;
  onNavigate: () => void;
}

/** Projects and handed-out work of one read, or why there is none. */
export function CentralOverviewView({ state, onRetry, rows, needs, now, onNavigate }: ViewProps) {
  const t = SAY();
  const { data, problem } = state;
  if (!data && !problem) return <p role="status" className="px-2 text-xs text-muted-foreground">{t.loading}</p>;
  return (
    <>
      {problem && (
        <div role="status" className="flex min-w-0 flex-col items-start gap-2 px-2 text-xs text-muted-foreground">
          <p>{data ? t.old : problem === "down" ? t.down : t.error}</p>
          <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{t.again}</Button>
        </div>
      )}
      {data && (
        <>
          <CentralProjects projects={data.projects} more={data.more} rows={rows} needs={needs} now={now} onNavigate={onNavigate} />
          <CentralHandoffs handoffs={data.handoffs ?? []} now={now} onNavigate={onNavigate} />
          <CentralNewsList news={data.news ?? []} rows={rows} projects={data.projects} now={now} />
        </>
      )}
    </>
  );
}

export function CentralSide({ readOnly, onNavigate }: { readOnly: boolean; /** A link was followed (closes the drawer on a phone). */ onNavigate: () => void }) {
  const { data, problem, retry } = useCentralOverview();
  const rows = useManagerRows() ?? [];
  const needs = useNeeds().view?.items ?? [];
  const now = useNow();
  return (
    <div className="flex min-w-0 flex-col gap-4 p-2">
      <div className="px-2"><NeedsSection readOnly={readOnly} onDone={retry} /></div>
      <CentralOverviewView state={{ data, problem }} onRetry={retry} rows={rows} needs={needs} now={now} onNavigate={onNavigate} />
    </div>
  );
}
