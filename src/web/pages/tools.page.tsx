import { useEffect, useRef, useState } from "react";
import { Wrench } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToolDetail } from "@/components/tools.detail.tsx";
import { ToolsList } from "@/components/tools.list.tsx";
import { ToolsSummary } from "@/components/tools.summary.tsx";
import { ToolboxView } from "@/components/tools.toolbox.tsx";
import { BOX_SAY } from "@/lib/tools.toolbox.words.ts";
import { Button } from "@/components/ui/button.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import type { McpView } from "../../server/claude.types.ts";
import { toolKey, type ToolboxDetail, type ToolCall, type ToolRow, type ToolUseReply } from "../../tools/tools.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { read } from "@/lib/api.store.ts";
import { sendJson } from "@/lib/api.write.ts";
import { withParams } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { TOOLS_API, TOOLS_PATH } from "@/components/tools.tab.note.tsx";
import { filterOf, filterTools, isFiltering, isSkill,sectionOf, toolTitle, unseenServers, type ToolFilter } from "@/lib/tools.view.ts";
import { TOOLS_SAY } from "@/lib/tools.words.ts";

const SEEN_API = `${TOOLS_API}/seen`;

/**
 * Saves the names as seen once the rows are on screen, then reads the list again so the tab and the next visit drop their marks.
 * The returned names were new at some point of this visit and keep their mark.
 */
function useSeen(rows: ToolRow[] | undefined): ReadonlySet<string> {
  const fresh = useRef(new Set<string>());
  const sent = useRef(false);
  rows?.forEach((r) => { if (r.isNew) fresh.current.add(toolKey(r)); });
  useEffect(() => {
    if (!rows || sent.current) return;
    sent.current = true;
    sendJson("PUT", SEEN_API, {}, "").then(
      () => read(TOOLS_API, { force: true }),
      // Nothing for the owner to do: the marks simply come again on the next visit (a read-only dashboard, say).
      (err: Error) => console.warn(`save seen tools: ${err.message}`),
    );
  }, [rows]);
  return fresh.current;
}

/** Team › Tools: what every agent can use, what it can touch, who may and who did. */
export function ToolsPage({ dataVersion, params }: { dataVersion: number; params: URLSearchParams }) {
  const say = TOOLS_SAY();
  const [retry, setRetry] = useState(0);
  const [useRetry, setUseRetry] = useState(0);
  const [callsRetry, setCallsRetry] = useState(0);
  const list = useApi<ToolRow[]>(TOOLS_API, {}, dataVersion + retry);
  // Counting use is the slower read: once per visit, never on a data tick, and the list does not wait for it.
  const usage = useApi<ToolUseReply>(`${TOOLS_API}/use`, {}, useRetry);
  // Read for the server names alone; nothing else in it is shown.
  const mcp = useApi<McpView>("/api/claude/mcp");
  const fresh = useSeen(list.data);
  const hideProjects = usePrivacy(dataVersion) !== false;
  const now = useNow();

  const rows = list.data?.map((r) => ({ ...r, isNew: fresh.has(toolKey(r)) }));
  const use = usage.data && new Map(usage.data.tools.map((t) => [t.name, t]));
  const useFailed = !usage.data && !!usage.error;
  const filter = filterOf(params);
  const route = { path: TOOLS_PATH, params };
  const onFilter = (patch: Partial<ToolFilter>) => location.replace(withParams(route, patch));
  const close = () => location.replace(withParams(route, { tool: undefined }));

  const open = rows?.find((r) => toolKey(r) === params.get("tool"));
  const made = open?.toolbox && { ...open, toolbox: open.toolbox };
  const recent = useApi<ToolCall[]>(open && !made && !isSkill(open) ? `${TOOLS_API}/recent` : null, { name: open?.name }, callsRetry);
  const detail = useApi<ToolboxDetail>(made ? `${TOOLS_API}/toolbox` : null, { id: made?.name }, callsRetry);
  // The filter for the agents' own tools with none made yet: one quiet line, not "nothing matches".
  const noneMade = filter.origin.includes("toolbox") && rows?.every((r) => !r.toolbox);
  const shown = rows && filterTools(rows, filter, use);
  const section = open && sectionOf(open);
  const group = section && (section === "undescribed" ? say.notDescribedTitle : say.groups[section][0]);
  const unseen = rows ? unseenServers(mcp.data?.servers ?? [], rows) : [];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader title={say.title} icon={Wrench} description={say.what} />
      {!rows ? (list.error
        ? <div role="alert" className="flex flex-col items-start gap-3 text-sm">
            <p>{say.failed} <span className="break-words text-muted-foreground">{list.error.message}</span></p>
            <Button type="button" variant="outline" size="sm" onClick={() => setRetry((n) => n + 1)}>{say.retry}</Button>
          </div>
        : <div role="status" aria-label={say.loading} className="flex flex-col gap-3">
            <SkeletonBar className="h-20 w-full rounded-lg" />
            {[0, 1, 2, 3].map((n) => <SkeletonBar key={n} className="h-24 w-full rounded-lg" />)}
          </div>
      ) : <>
        <ToolsSummary rows={rows} use={use} since={usage.data?.since} useFailed={useFailed} onRetryUse={() => setUseRetry((n) => n + 1)} filter={filter} onFilter={onFilter} />
        {noneMade && <p role="status" className="text-sm text-muted-foreground">{BOX_SAY().none}</p>}
        {!rows.length ? <EmptyState title={say.emptyTitle} icon={Wrench} />
          : noneMade && !shown!.length ? null
          : shown!.length ? <ToolsList rows={shown!} all={rows} filtering={isFiltering(filter)} use={use} useFailed={useFailed} now={now} hrefOf={(name) => withParams(route, { tool: name })} />
          : filter.show === "unused" && !use ? <p role="status" className="text-sm text-muted-foreground">{useFailed ? say.useFailed : say.loading}</p>
          : <EmptyState title={say.noMatchTitle} line={say.noMatch} action={{ label: say.clear, onClick: () => onFilter({ q: "", show: "", origin: [], reach: [], role: [] }) }} />}
        {unseen.length > 0 && <p className="text-xs break-words text-muted-foreground">{say.unseenServers(unseen.join(", "))}</p>}
      </>}
      <SidePanel open={!!open} title={open ? toolTitle(open.name) : ""} description={group} onClose={close}>
        {made
          ? <ToolboxView key={toolKey(made)} row={made} use={use} useFailed={useFailed} detail={detail.stale ? undefined : detail.data} detailFailed={!!detail.error}
              onRetry={() => setCallsRetry((n) => n + 1)} onActed={() => { setRetry((n) => n + 1); setCallsRetry((n) => n + 1); }} hideProjects={hideProjects} now={now} />
          : open && <ToolDetail key={open.name} row={open} use={use} useFailed={useFailed} calls={recent.stale ? undefined : recent.data} callsFailed={!!recent.error}
              onRetryCalls={() => setCallsRetry((n) => n + 1)} hideProjects={hideProjects} now={now} />}
      </SidePanel>
    </div>
  );
}
