import { useEffect, useState } from "react";
import { Gift, Search } from "lucide-react";
import { buildKey, type NoteCategory, type Release, type WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { WhatsnewRelease } from "@/components/whatsnew.release.tsx";
import { cn } from "@/lib/cn.ts";
import { TABLE_SEARCH_MAX_CHARS } from "@/lib/table.query.ts";
import { loadOlder, loadRest, loadWhatsnew, markAllSeen, useWhatsnew } from "@/lib/whatsnew.client.ts";
import { CATEGORIES, CATEGORY_LABEL, filterReleases, isFiltering, openAtFirst, releaseKey, toggleCategory } from "@/lib/whatsnew.filter.ts";

/** What the page body needs: the first page, older pages loaded so far, the filter and the actions. */
export interface WhatsnewBodyProps {
  view: WhatsnewView;
  older: Release[];
  q: string;
  cats: ReadonlySet<NoteCategory>;
  onQuery: (q: string) => void;
  onToggle: (c: NoteCategory) => void;
  onMarkAll: () => void;
  onOlder: () => void;
  busy?: "mark" | "older" | null;
  error?: string | null;
  onCloseError: () => void;
}

/** The search box and the four category chips, sticky under the top bar. */
function FilterBar({ q, cats, onQuery, onToggle }: Pick<WhatsnewBodyProps, "q" | "cats" | "onQuery" | "onToggle">) {
  return (
    <div role="search" className="sticky top-12 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:px-3">
      <label className="relative min-w-0 flex-1 basis-48">
        <span className="sr-only">Search changes</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={q} maxLength={TABLE_SEARCH_MAX_CHARS} placeholder="Search changes" onChange={(e) => onQuery(e.target.value)} className="pl-8" />
      </label>
      <div role="group" aria-label="Categories" className="flex flex-wrap gap-1.5">
        {CATEGORIES.map((c) => (
          <Button key={c} type="button" size="sm" variant={cats.has(c) ? "default" : "outline"} aria-pressed={cats.has(c)} onClick={() => onToggle(c)}
            className={cn(c === "breaking" && !cats.has(c) && "text-tone-danger-fg")}>
            {CATEGORY_LABEL[c]}
          </Button>
        ))}
      </div>
    </div>
  );
}

/** The page without its data hooks (tests render it to a string): header, filter bar, releases, Show older. */
export function WhatsnewBody(p: WhatsnewBodyProps) {
  const all = [...p.view.releases, ...p.older];
  const filtering = isFiltering(p.q, p.cats);
  const shown = filterReleases(all, p.q, p.cats);
  const more = all.length < p.view.total;
  const unread = p.view.unread;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="What's new" icon={Gift}
        description={<>Installed version <span className="font-mono">{p.view.version}</span> · {unread ? `${unread} unread` : "all seen"}</>}
        actions={<Button type="button" variant="outline" size="sm" disabled={unread === 0 || p.busy === "mark"} onClick={p.onMarkAll}>{p.busy === "mark" ? "Marking…" : "Mark all as seen"}</Button>}
      />
      {p.error && <NoticeBar tone="danger" onClose={p.onCloseError}>{p.error}</NoticeBar>}
      <FilterBar q={p.q} cats={p.cats} onQuery={p.onQuery} onToggle={p.onToggle} />
      {shown.length === 0
        ? <EmptyState icon={Gift} title={filtering ? "No changes match" : "No release notes in this build"} line={filtering ? "Try another word or clear the categories." : undefined} />
        : <div className="flex flex-col gap-3">{shown.map((r, i) => <WhatsnewRelease key={releaseKey(r)} release={r} open={openAtFirst(shown, i, filtering)} />)}</div>}
      {more && (
        <Button type="button" variant="outline" className="self-center" disabled={p.busy === "older"} onClick={p.onOlder}>
          {p.busy === "older" ? "Loading…" : "Show older"}
        </Button>
      )}
    </div>
  );
}

/** #/whatsnew: this build's release notes, newest first, with search, category chips and Mark all as seen. */
export function WhatsnewPage({ dataVersion }: { dataVersion?: number }) {
  const { view, error } = useWhatsnew(dataVersion);
  const [q, setQ] = useState("");
  const [cats, setCats] = useState<ReadonlySet<NoteCategory>>(new Set());
  // Older pages belong to the build they were read from; a re-read view of another build starts again.
  const [loaded, setLoaded] = useState<{ build: string; releases: Release[] }>({ build: "", releases: [] });
  const [busy, setBusy] = useState<"mark" | "older" | null>(null);
  const [fail, setFail] = useState<string | null>(null);
  const build = view ? buildKey(view) : "";
  const older = loaded.build === build ? loaded.releases : [];
  const searchNeedsRest = !!view && isFiltering(q, cats) && view.releases.length + older.length < view.total;
  const run = (kind: "mark" | "older", what: string, job: () => Promise<void>) => {
    setBusy(kind);
    setFail(null);
    job().catch((e: unknown) => setFail(`${what} failed: ${(e as Error).message}`)).finally(() => setBusy(null));
  };
  const addOlder = (more: Release[]) => setLoaded((l) => ({ build, releases: [...(l.build === build ? l.releases : []), ...more] }));
  // A search or category covers every release of the build: read the ones not loaded yet, once per build when a search
  // starts (not per keystroke, so the deps are only these two).
  useEffect(() => {
    if (!searchNeedsRest || !view) return;
    run("older", "Searching older releases", async () => addOlder(await loadRest(view.releases.length + older.length, view.total)));
  }, [searchNeedsRest, build]);
  if (!view) {
    if (!error) return <p className="text-sm text-muted-foreground">Loading release notes…</p>;
    return <EmptyState icon={Gift} title="Release notes did not load" line={error.message} action={{ label: "Try again", onClick: () => void loadWhatsnew(true) }} />;
  }
  return (
    <WhatsnewBody
      view={view} older={older} q={q} cats={cats} busy={busy} error={fail}
      onQuery={setQ} onToggle={(c) => setCats((s) => toggleCategory(s, c))} onCloseError={() => setFail(null)}
      onMarkAll={() => run("mark", "Mark all as seen", markAllSeen)}
      onOlder={() => run("older", "Show older", async () => addOlder((await loadOlder(view.releases.length + older.length)).releases))}
    />
  );
}
