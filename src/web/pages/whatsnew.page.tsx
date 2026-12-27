import { useEffect, useState } from "react";
import { Gift, Search } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { buildKey, type NoteCategory, type Release, type WhatsnewView } from "../../whatsnew/whatsnew.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
import { WhatsnewRelease } from "@/components/whatsnew.release.tsx";
import { cn } from "@/lib/cn.ts";
import { useUpdateCheck } from "@/lib/settings.client.ts";
import { TABLE_SEARCH_MAX_CHARS } from "@/lib/table.query.ts";
import { loadOlder, loadRest, loadWhatsnew, markAllSeen, markOnOpen, useWhatsnew, type Visit } from "@/lib/whatsnew.client.ts";
import { CATEGORIES, CATEGORY_LABEL, filterReleases, isFiltering, openAtFirst, releaseKey, toggleCategory, visitVerdict } from "@/lib/whatsnew.filter.ts";

const SAY = words(
  {
    search: "Search changes", categories: "Categories", title: "What's new", marking: "Marking…", markAll: "Mark all as seen",
    noMatch: "No changes match", noNotes: "No release notes in this build", tryOther: "Try another word or clear the categories.",
    loading: "Loading…", older: "Show older", searching: "Searching older releases", failed: (what: string, why: string) => `${what} failed: ${why}`,
    loadingNotes: "Loading release notes…", notLoaded: "Release notes did not load", retry: "Try again",
  },
  {
    search: "Cari perubahan", categories: "Kategori", title: "What's new", marking: "Menandai…", markAll: "Tandai semua sudah dilihat",
    noMatch: "Tidak ada perubahan yang cocok", noNotes: "Versi ini tidak punya catatan rilis", tryOther: "Coba kata lain atau kosongkan kategori.",
    loading: "Memuat…", older: "Tampilkan yang lebih lama", searching: "Mencari di rilis lama", failed: (what, why) => `${what} gagal: ${why}`,
    loadingNotes: "Memuat catatan rilis…", notLoaded: "Catatan rilis tidak termuat", retry: "Coba lagi",
  },
);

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
  /** The seen state when the page opened; the view's own when absent. */
  visit?: Visit;
  /** The page is marking itself as seen: no button meanwhile. */
  opening?: boolean;
  /** The update check says this build is the newest release. */
  newest?: boolean;
}

/** The search box and the four category chips, sticky under the top bar. */
function FilterBar({ q, cats, onQuery, onToggle }: Pick<WhatsnewBodyProps, "q" | "cats" | "onQuery" | "onToggle">) {
  const t = SAY();
  const category = CATEGORY_LABEL();
  return (
    <div role="search" className="sticky top-12 z-20 -mx-4 flex flex-wrap items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur sm:mx-0 sm:rounded-lg sm:border sm:px-3">
      <label className="relative min-w-0 flex-1 basis-48">
        <span className="sr-only">{t.search}</span>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" value={q} maxLength={TABLE_SEARCH_MAX_CHARS} placeholder={t.search} onChange={(e) => onQuery(e.target.value)} className="pl-8" />
      </label>
      <div role="group" aria-label={t.categories} className="flex flex-wrap gap-1.5">
        {CATEGORIES.map((c) => (
          <Button key={c} type="button" size="sm" variant={cats.has(c) ? "default" : "outline"} aria-pressed={cats.has(c)} onClick={() => onToggle(c)}
            className={cn(c === "breaking" && !cats.has(c) && "text-tone-danger-fg")}>
            {category[c]}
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
  const visit = p.visit ?? p.view;
  const t = SAY();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t.title} icon={Gift}
        description={<VerdictLine {...visitVerdict(p.view.version, !!p.newest, visit)} />}
        actions={p.view.unread > 0 && !p.opening
          ? <Button type="button" variant="outline" size="sm" busy={p.busy === "mark" && "write"} disabled={p.busy === "mark"} onClick={p.onMarkAll}>{p.busy === "mark" ? t.marking : t.markAll}</Button>
          : undefined}
      />
      {p.error && <NoticeBar tone="danger" onClose={p.onCloseError}>{p.error}</NoticeBar>}
      <FilterBar q={p.q} cats={p.cats} onQuery={p.onQuery} onToggle={p.onToggle} />
      {shown.length === 0
        ? <EmptyState icon={Gift} title={filtering ? t.noMatch : t.noNotes} line={filtering ? t.tryOther : undefined} />
        : <div className="flex flex-col gap-3">{shown.map((r, i) => <WhatsnewRelease key={releaseKey(r)} release={r} open={openAtFirst(shown, i, filtering)} seen={visit.seen} flat={filtering} />)}</div>}
      {more && (
        <Button type="button" variant="outline" className="self-center" busy={p.busy === "older" && "look"} disabled={p.busy === "older"} onClick={p.onOlder}>
          {p.busy === "older" ? t.loading : t.older}
        </Button>
      )}
    </div>
  );
}

/** #/whatsnew: this build's release notes, newest first, with search and category chips. Opening it marks them seen. */
export function WhatsnewPage({ dataVersion }: { dataVersion?: number }) {
  const { view, error } = useWhatsnew(dataVersion);
  const update = useUpdateCheck().data;
  const [visit, setVisit] = useState<Visit | null>(null);
  const [opening, setOpening] = useState(true);
  if (view && !visit) setVisit({ seen: view.seen, unread: view.unread });
  useEffect(() => {
    if (visit) void markOnOpen(visit).finally(() => setOpening(false));
  }, [visit]);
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
    job().catch((e: unknown) => setFail(SAY().failed(what, (e as Error).message))).finally(() => setBusy(null));
  };
  const addOlder = (more: Release[]) => setLoaded((l) => ({ build, releases: [...(l.build === build ? l.releases : []), ...more] }));
  // A search or category covers every release of the build: read the ones not loaded yet, once per build when a search
  // starts (not per keystroke, so the deps are only these two).
  useEffect(() => {
    if (!searchNeedsRest || !view) return;
    run("older", SAY().searching,async () => addOlder(await loadRest(view.releases.length + older.length, view.total)));
  }, [searchNeedsRest, build]);
  const t = SAY();
  if (!view) {
    if (!error) return <p className="text-sm text-muted-foreground">{t.loadingNotes}</p>;
    return <EmptyState icon={Gift} title={t.notLoaded} line={error.message} action={{ label: t.retry, onClick: () => void loadWhatsnew(true) }} />;
  }
  return (
    <WhatsnewBody
      view={view} older={older} q={q} cats={cats} busy={busy} error={fail} visit={visit ?? undefined} opening={opening}
      newest={!!update?.latest && !update.error && !update.newer && update.current === view.version}
      onQuery={setQ} onToggle={(c) => setCats((s) => toggleCategory(s, c))} onCloseError={() => setFail(null)}
      onMarkAll={() => run("mark", t.markAll, markAllSeen)}
      onOlder={() => run("older", t.older,async () => addOlder((await loadOlder(view.releases.length + older.length)).releases))}
    />
  );
}
