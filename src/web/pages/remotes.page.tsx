import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/page.header.tsx";
import { RemoteAddWizard } from "@/components/remote.add.wizard.tsx";
import { RemoteCard } from "@/components/remote.card.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { RemoteSkeleton } from "@/components/remote.skeleton.tsx";
import { useRemoteToasts } from "@/components/remote.toasts.tsx";
import { RemotesEmpty } from "@/components/remotes.empty.tsx";
import { RemotesFilterBar, RemotesSummaryStrip } from "@/components/remotes.summary.tsx";
import { Button } from "@/components/ui/button.tsx";
import { COULDNT } from "@/lib/error.copy.ts";
import { useHeld } from "@/lib/held.use.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { fetchNodes, type NodeSummary } from "@/lib/nodes.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { useRemotesStream, useSshHosts } from "@/lib/remotes.client.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { remotesLine, summarize, visibleRemotes, type RemoteFilter } from "@/lib/remotes.view.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/** A burst of stream pushes (one per probe or state change) makes one reload of the list this long after the last. */
export const PUSH_RELOAD_DEBOUNCE_MS = 1_000;
/** Safety net: the list is read again this often while the tab is visible, in case a push was missed. */
export const LIST_POLL_MS = 60_000;
const SKELETONS = 3;

const header = (line?: string) => <PageHeader icon={NAV_ICON.nodes} title="Remotes" description={line ?? REMOTES_SAY().description} />;

/** `#/remotes` (`#/nodes` too): the remote machines as collapsed cards under a summary and a sticky search; it follows the engine's stream, so there is no Refresh. On a tunnelled dashboard it says remotes are managed from the laptop. */
export function RemotesPage({ dataVersion }: { dataVersion: number }) {
  const place = useDashboardPlace();
  if (place.local === false) return <div className="flex flex-col gap-4">{header()}<RemoteOnly /></div>;
  return <RemotesBoard dataVersion={dataVersion} />;
}

function RemotesBoard({ dataVersion }: { dataVersion: number }) {
  const { tunnels, forwards, pushes, hostRunning } = useRemotesStream();
  const { notify, toasts } = useRemoteToasts();
  const { data, hold } = useHeld<NodeSummary[]>("page:remotes");
  const nodes = data ?? null;
  const [fresh, setFresh] = useState(false);
  /** The list is from an earlier visit and was not read again yet. */
  const stale = nodes !== null && !fresh;
  const [error, setError] = useState<Error | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<RemoteFilter>("all");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      hold((await fetchNodes()).nodes);
      setFresh(true);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  }, [hold]);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, LIST_POLL_MS), [load]);
  useEffect(() => {
    if (pushes === 0) return;
    const t = setTimeout(() => void load(), PUSH_RELOAD_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [pushes, load]);

  const shown = useMemo(() => (nodes ? visibleRemotes(nodes, tunnels, query, filter) : []), [nodes, tunnels, query, filter]);
  const summary = useMemo(() => summarize(nodes ?? []), [nodes]);
  const attention = useMemo(() => (nodes ? visibleRemotes(nodes, tunnels, "", "attention").length : 0), [nodes, tunnels]);
  const t = REMOTES_SAY();
  const write = useWriteMode();
  const hosts = useSshHosts(write === true && (adding || nodes?.length === 0), dataVersion);

  if (error && isLocalOnly(error)) return <div className="flex flex-col gap-4">{header()}<RemoteOnly /></div>;
  return (
    <div className="flex flex-col gap-4">
      {header(nodes ? remotesLine(summary, stale) : undefined)}
      {error && stale && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          <span className="min-w-0 break-words">{COULDNT()(t.loadWhat, error.message)}</span>
          <Button size="sm" variant="outline" onClick={() => void load()}>{t.retry}</Button>
        </div>
      )}
      {nodes && <RemotesSummaryStrip summary={summary} stale={stale} filter={filter} onFilter={setFilter} searching={query !== ""} onClear={() => { setQuery(""); setFilter("all"); }} />}
      {/* With no remotes there is nothing to search or filter, and the empty page has the one add button. */}
      {nodes?.length !== 0 && <RemotesFilterBar query={query} onQuery={setQuery} filter={filter} onFilter={setFilter} onAdd={() => setAdding(true)} shown={shown.length} total={nodes?.length ?? 0} online={stale ? undefined : summary.online} attention={attention} />}
      {adding && <RemoteAddWizard hosts={hosts} notify={notify} onAdded={() => void load()} onClose={() => setAdding(false)} />}
      {error && !nodes ? <p role="alert" className="text-sm text-tone-danger-fg">{COULDNT()(t.loadWhat, error.message)}</p>
        : !nodes ? <div role="status" aria-label={t.loading} className="flex flex-col gap-2">{Array.from({ length: SKELETONS }, (_, i) => <RemoteSkeleton key={i} />)}</div>
        : nodes.length === 0 ? (adding ? null : <RemotesEmpty hasHosts={hosts.length > 0} onAdd={() => setAdding(true)} />)
        : shown.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">{t.noMatch}</p>
        : <ul className="flex flex-col gap-2">{shown.map((n) => <RemoteCard key={n.name} node={n} stale={stale} tunnel={tunnels.get(n.name)} hostRunning={hostRunning} forwards={forwards ? (forwards.get(n.name) ?? []) : null} notify={notify} onChanged={() => void load()} />)}</ul>}
      {toasts}
    </div>
  );
}
