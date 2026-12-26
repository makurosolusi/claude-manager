import { CentralHandoffs } from "@/components/central.handoffs.tsx";
import { CentralNewsList } from "@/components/central.news.tsx";
import { CentralProjects } from "@/components/central.projects.tsx";
import { CENTRAL_NEEDS_ID, CentralToday } from "@/components/central.today.tsx";
import { useNeedsActions } from "@/components/needs.act.tsx";
import { NeedsFoot, NeedsSection } from "@/components/needs.list.tsx";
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
    old: "This may be out of date: it could not be refreshed.", again: "Try again", empty: "Ask Central to pass work to a project.",
  },
  {
    loading: "Memuat proyek Anda…", error: "Proyek Anda tidak bisa dimuat.", down: "Proyek Anda tidak bisa ditampilkan selagi layanan latar belakang mati.",
    old: "Ini mungkin sudah lama: belum bisa diperbarui.", again: "Coba lagi", empty: "Minta Central meneruskan pekerjaan ke proyek.",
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
      {data && !data.projects.length && !data.more && !data.handoffs?.length && !data.news?.length && <p className="px-2 text-xs text-muted-foreground">{t.empty}</p>}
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

interface SideProps {
  readOnly: boolean;
  /** A link was followed (closes the drawer on a phone). */
  onNavigate: () => void;
  /** Central's chat. */
  chat?: string;
  /** Told while the "Today" block is on screen. */
  onShown?: (shown: boolean) => void;
}

export function CentralSide({ readOnly, onNavigate, chat, onShown }: SideProps) {
  const { data, problem, retry } = useCentralOverview();
  const rows = useManagerRows() ?? [];
  const needsState = useNeeds();
  const actions = useNeedsActions(retry);
  const needs = needsState.view?.items ?? [];
  const now = useNow();
  return (
    <div className="flex min-w-0 flex-col gap-4 p-2">
      <CentralToday overview={{ data, problem }} chat={chat} readOnly={readOnly} onRetryOverview={retry} onNavigate={onNavigate} onShown={onShown} />
      {/* No limit is reached: it only makes the list take no room at zero (needs.list.tsx). What was closed or put off stays. */}
      <div id={CENTRAL_NEEDS_ID} tabIndex={-1} className="min-w-0 px-2 empty:hidden">
        <NeedsSection readOnly={readOnly} onDone={retry} limit={Infinity} />
        {needsState.count === 0 && <>{actions.said}<NeedsFoot needs={needsState} actions={actions} readOnly={readOnly} /></>}
      </div>
      <CentralOverviewView state={{ data, problem }} onRetry={retry} rows={rows} needs={needs} now={now} onNavigate={onNavigate} />
    </div>
  );
}
