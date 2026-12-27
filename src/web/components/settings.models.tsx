import { Cpu, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { AgentsResponse } from "../../server/agents.types.ts";
import type { TiersResponse } from "../../server/tiers.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentsHierarchy }from "@/components/agents.hierarchy.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { TierEditorHost } from "@/components/tier.editor.host.tsx";
import { Button } from "@/components/ui/button.tsx";
import { poolRows } from "@/lib/agents.owner.ts";
import { useApi } from "@/lib/api.client.ts";
import { ApiWriteError, sendJson } from "@/lib/api.write.ts";
import { fmtRelative } from "@/lib/format.ts";
import type { Tier } from "@/lib/model.tier.ts";
import { sectionOf } from "@/lib/settings.registry.ts";
import { catalogLine, refreshFailureText, type CatalogStatus } from "@/lib/tier.models.ts";
import { TIER_LIVE_NOTE, tierSavedText } from "@/lib/tier.write.ts";
import { words } from "../../lang/lang.ts";

/** Asks the server to fetch the live model lists now (wave 2 adds the route; a 404 means it is not there yet). */
export const REFRESH_PATH = "/api/tiers/refresh";

const ANCHOR = "scroll-mt-20 rounded-lg transition-colors duration-700 data-[flash]:bg-tone-info-bg";

const SAY = words(
  { checked: "Checked for new models.", failed: (why: string) => `Couldn't load the models. ${why}`, loading: "Loading…", checking: "Checking…", check: "Check now" },
  { checked: "Sudah dicek ada model baru atau tidak.", failed: (why: string) => `Gagal memuat model. ${why}`, loading: "Memuat…", checking: "Memeriksa…", check: "Periksa sekarang" },
);

/** Settings › Models: where the model list came from with Check now, the hierarchy with one card per tier, and the tier editor. */
export function ModelsSection({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<{ tier: Tier; preselect?: string } | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "info" | "danger"; text: string; live?: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  const tiers = useApi<TiersResponse>("/api/tiers", {}, tick);
  const agents = useApi<AgentsResponse>("/api/agents", {}, tick);
  const reload = () => setTick((t) => t + 1);
  const catalog = (tiers.data as (TiersResponse & { catalog?: CatalogStatus }) | undefined)?.catalog;
  const s = sectionOf("models");

  const check = async () => {
    if (!tiers.data) return;
    setChecking(true);
    setNotice(null);
    try {
      await sendJson<unknown>("POST", REFRESH_PATH, undefined, tiers.data.etag);
      setNotice({ tone: "success", text: SAY().checked });
      reload();
    } catch (e) {
      const status = e instanceof ApiWriteError ? e.status : undefined;
      const message = e instanceof ApiWriteError ? e.serverMessage : e instanceof Error ? e.message : String(e);
      setNotice({ tone: status === 404 ? "info" : "danger", text: refreshFailureText(status, message) });
    } finally {
      setChecking(false);
    }
  };

  return (
    <>
      <PageHeader icon={Cpu} title={s.label} description={s.description} />
      {notice && (
        <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}{notice.live && <span className="mt-0.5 block text-xs opacity-80">{TIER_LIVE_NOTE}</span>}
        </NoticeBar>
      )}
      <div id="setting-models" className={`flex flex-col gap-4 ${ANCHOR}`}>
        <div data-spot="models-check" className={`flex flex-wrap items-center gap-2 rounded-lg bg-card px-4 py-2 ${ANCHOR}`}>
          <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">
            {tiers.data ? catalogLine(catalog, Date.now(), fmtRelative) : tiers.error ? SAY().failed(tiers.error.message) : <><ActMark act="look" className="mr-1.5 align-middle" />{SAY().loading}</>}
          </p>
          {write && (
            <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" busy={checking && "look"} disabled={!tiers.data || checking} onClick={() => void check()}>
              <RefreshCw aria-hidden />{checking ? SAY().checking : SAY().check}
            </Button>
          )}
        </div>
        <div data-spot="models-hierarchy" className={ANCHOR}>
          <AgentsHierarchy items={poolRows(agents.data?.items ?? [])} tiers={tiers.data} tiersError={tiers.error} onRetry={reload} write={write}
            onEdit={(tier, preselect) => setEditing({ tier, preselect })} />
        </div>
      </div>
      {editing && tiers.data && agents.data && (
        <TierEditorHost tier={editing.tier} preselect={editing.preselect} data={tiers.data} items={agents.data.items} onClose={() => setEditing(null)} onReload={reload}
          onSaved={(r) => { setEditing(null); setNotice({ tone: "success", text: tierSavedText(r), live: true }); reload(); }} />
      )}
    </>
  );
}
