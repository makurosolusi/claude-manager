import { useEffect, useState } from "react";
import { Brain, Globe } from "lucide-react";
import type { BrainListRow, BrainSearchHit } from "../../brain/brain.types.ts";
import type { GlobalView } from "@/lib/brain.global.client.ts";
import { GlobalNotes } from "@/components/brain.global.tsx";
import { BackToList, MemoryDetail } from "@/components/memory.detail.tsx";
import { MemoryListControls, MemoryProjectList, SEARCH_ID } from "@/components/memory.list.tsx";
import { MemorySearchHits } from "@/components/memory.search.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { LearningPanel } from "@/components/workspace.dock.learning.tsx";
import { StaleNote } from "@/components/workspace.dock.cards.tsx";
import { QuietFold } from "@/components/quiet.fold.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { memoryApi } from "@/lib/brain.client.ts";
import { cn } from "@/lib/cn.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { useAutoOpen, useWide, writeLast } from "@/lib/last.opened.ts";
import { GLOBAL_KEY, isTyping, memoryHref, openOrder, visibleRows, type MemorySort } from "@/lib/memory.model.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    searchFailed: "search the notes", emptyTitle: "No project memory yet", what: "What is this?",
    about: "Memory is what your managers remember about each project: its goal, where it stands, the decisions made and why, open tasks, conventions, don'ts and risks. A manager reads it at the start of every session, so work picks up where it stopped.",
    writes: "Your manager writes it by itself while working. You can add, change, pin or delete any note, and every change can be undone.",
    keys: "Keys:", keySearch: "search", keyMove: "move between projects", keyNew: "new note",
    description: "What your managers remember about each project.", what_read: "the project memory", list: "Project list", loading: "Loading projects…",
    noMatch: (q: string) => `No project name matches “${q}”.`, notes: "Notes", global: "Notes every project starts with.",
    learning: "Learning", better: "Is your manager getting better? The last 14 days against the 14 before.",
  },
  {
    searchFailed: "mencari catatan", emptyTitle: "Belum ada ingatan proyek", what: "Apa ini?",
    about: "Memory berisi yang diingat manager tentang tiap proyek: tujuan, keadaan sekarang, keputusan beserta alasannya, tugas terbuka, kebiasaan, larangan dan risiko. Manager membacanya di awal setiap session, jadi kerja berlanjut dari tempat terakhir.",
    writes: "Manager Anda menulisnya sendiri sambil bekerja. Anda bisa menambah, mengubah, menyematkan atau menghapus catatan, dan setiap perubahan bisa dibatalkan.",
    keys: "Key:", keySearch: "cari", keyMove: "pindah antarproyek", keyNew: "catatan baru",
    description: "Yang diingat manager tentang tiap proyek.", what_read: "ingatan proyek", list: "List proyek", loading: "Memuat proyek…",
    noMatch: (q) => `Tidak ada nama proyek yang cocok dengan “${q}”.`, notes: "Catatan", global: "Catatan yang dipakai semua proyek sejak awal.",
    learning: "Pembelajaran", better: "Apakah manager Anda makin baik? 14 hari terakhir dibandingkan 14 hari sebelumnya.",
  },
);

/** Shortest query that also searches note text (one letter would match nearly every note). */
const NOTE_SEARCH_MIN = 2;
const SEARCH_DEBOUNCE_MS = 200;
const LAST_MEMORY_KEY = "cm.memory.last";

/** Every note matching `q` across all brains, debounced; undefined while a search runs. */
function useNoteSearch(q: string): { hits: BrainSearchHit[] | undefined; error: string | null } {
  const [state, setState] = useState<{ hits: BrainSearchHit[] | undefined; error: string | null }>({ hits: undefined, error: null });
  useEffect(() => {
    const query = q.trim();
    setState({ hits: undefined, error: null });
    if (query.length < NOTE_SEARCH_MIN) return;
    let alive = true;
    const t = setTimeout(() => {
      memoryApi.search(query).then((r) => alive && setState({ hits: r.items, error: null }), (e: unknown) => alive && setState({ hits: [], error: COULDNT()(SAY().searchFailed, (e as Error).message) }));
    }, SEARCH_DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(t); };
  }, [q]);
  return state;
}

/** What memory is and how it fills in. */
function MemoryAbout() {
  const t = SAY();
  return (
    <>
      <p>{t.about}</p>
      <p>{t.writes}</p>
      <p className="text-xs">{t.keys} <kbd className="rounded bg-foreground/[0.06] px-1 font-mono">/</kbd> {t.keySearch} · <kbd className="rounded bg-foreground/[0.06] px-1 font-mono">↑</kbd><kbd className="rounded bg-foreground/[0.06] px-1 font-mono">↓</kbd> {t.keyMove} · <kbd className="rounded bg-foreground/[0.06] px-1 font-mono">n</kbd> {t.keyNew}</p>
    </>
  );
}

/** `#/memory[/<key>][?s=<section>&n=<note>]`: projects on the left, the open one's notes on the right; stacked on phones. */
export function MemoryPage({ dataVersion, selected = null, params = new URLSearchParams() }: { dataVersion: number; selected?: string | null; params?: URLSearchParams }) {
  const readOnly = useWriteMode() === false;
  const [tick, setTick] = useState(0);
  const list = useApi<{ items: BrainListRow[] }>("/api/brain", {}, dataVersion + tick);
  const global = useApi<GlobalView>("/api/brain/_global", {}, dataVersion + tick);
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<MemorySort>("recent");
  const [hideEmpty, setHideEmpty] = useState(true);
  const all = list.data?.items ?? [];
  const rows = visibleRows(all, { q, sort, hideEmpty });
  const hidden = visibleRows(all, { q, sort, hideEmpty: false }).length - rows.length;
  const search = useNoteSearch(q);
  // On a wide screen a project is open at once; the address still wins, and on a phone the list stays first.
  const wide = useWide();
  const ids = list.data ? openOrder(all) : undefined;
  const auto = useAutoOpen({ storeKey: LAST_MEMORY_KEY, on: wide, explicit: selected, ids });
  const shownId = selected ?? auto.id;
  const row = all.find((r) => r.key === shownId) ?? all.flatMap((r) => r.worktrees ?? []).find((w) => w.key === shownId);
  useEffect(() => { if (selected && ids?.includes(selected)) writeLast(LAST_MEMORY_KEY, selected); }, [selected, !!list.data]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector("dialog[open]")) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById(SEARCH_ID)?.focus(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      const keys = [GLOBAL_KEY, ...rows.map((r) => r.key)];
      const at = shownId ? keys.indexOf(shownId) : -1;
      const next = keys[Math.max(0, Math.min(keys.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]!;
      e.preventDefault();
      location.hash = memoryHref(next);
      document.querySelector<HTMLElement>(`[data-memory-key="${CSS.escape(next)}"]`)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [rows, shownId]);

  const t = SAY();
  return (
    <div className="flex flex-col gap-4">
      <div className={cn("flex flex-col gap-2", selected && "max-md:hidden")}>
        <PageHeader icon={NAV_ICON.memory} title="Memory" description={t.description} />
        {all.length > 0 && (
          <QuietFold title={t.what} className="max-w-prose text-sm text-muted-foreground"><MemoryAbout /></QuietFold>
        )}
      </div>
      <div className={cn(selected && "max-md:hidden")}>
        <MemoryListControls c={{ q, setQ, sort, setSort, hideEmpty, setHideEmpty }} hidden={hidden} />
      </div>
      {/* The read retries by itself (useApi); the button asks at once. */}
      {list.error && <StaleNote what={t.what_read} facts={{ fail: { offline: false, message: list.error.message }, okAt: list.okAt ?? null }} onRetry={() => setTick((n) => n + 1)} />}
      <div className="grid min-w-0 gap-6 md:grid-cols-[minmax(260px,320px)_minmax(0,1fr)]">
        <aside aria-label={t.list} className={cn("flex min-w-0 flex-col gap-3 md:sticky md:top-16 md:max-h-[calc(100dvh-5rem-var(--status-bar))] md:self-start md:-m-1 md:overflow-y-auto md:p-1", selected && "max-md:hidden")}>
          {!list.data && !list.error && <p role="status" className="px-1 text-sm text-muted-foreground">{t.loading}</p>}
          {list.data && <MemoryProjectList rows={rows} selected={shownId}globalCount={global.data?.items.length} />}
          {list.data && q && !rows.length && <p role="status" className="px-1 text-sm text-muted-foreground">{t.noMatch(q)}</p>}
          {q.trim().length >= NOTE_SEARCH_MIN && <MemorySearchHits q={q} hits={search.hits} error={search.error} rows={all} />}
        </aside>
        <section className={cn("min-w-0", !selected && all.length > 0 && "max-md:hidden")} aria-label={t.notes}>
          {shownId === GLOBAL_KEY ? (
            <div className="flex flex-col gap-3">
              <header className="flex items-start gap-1">
                <BackToList />
                <div className="flex flex-col gap-0.5">
                  <h2 className="flex items-center gap-1.5 text-lg font-semibold tracking-[-0.01em]"><Globe aria-hidden className="size-4 shrink-0 text-muted-foreground" />Global</h2>
                  <p className="text-xs text-muted-foreground">{t.global}</p>
                </div>
              </header>
              <GlobalNotes brainKey={null} readOnly={readOnly} />
            </div>
          ) : shownId ? (
            <MemoryDetail key={shownId} brainKey={shownId} row={row} readOnly={readOnly} params={params} refresh={dataVersion} onListChanged={() => setTick((n) => n + 1)} />
          ) : list.data && !list.error && all.length === 0 && (
            <div className="flex max-w-prose flex-col gap-3 rounded-lg bg-card p-6 text-sm text-muted-foreground">
              <h2 className="text-base font-semibold text-foreground">{t.emptyTitle}</h2>
              <MemoryAbout />
            </div>
          )}
        </section>
      </div>
      {!selected && (
        <section aria-labelledby="memory-learning" className="flex max-w-prose flex-col gap-2">
          <h2 id="memory-learning" className="flex items-center gap-1.5 text-base font-semibold"><Brain aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.learning}</h2>
          <p className="text-sm text-muted-foreground">{t.better}</p>
          <LearningPanel onPage />
        </section>
      )}
    </div>
  );
}
