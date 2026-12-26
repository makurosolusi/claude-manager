import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronRight, Folder, FolderGit2, FolderOpen, History, House } from "lucide-react";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { cn } from "@/lib/cn.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import { browseFolders, crumbs, moveIndex, tildePath, type FolderEntry, type FolderListing, type Place } from "@/lib/workspace.folders.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

export const FOCUS = "focus-ring";
const PLACE = `flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-surface-hover sm:min-h-8 ${FOCUS}`;

const SAY = words(
  {
    browsing: "Browsing folders", path: "Folder path", go: "Go", places: "Places", recent: "Recent", none: "No folders here",
    first: (n: number) => `Showing the first ${n} folders. Type a path to go further.`, hidden: "Show hidden folders",
  },
  {
    browsing: "Menjelajah folder", path: "Path folder", go: "Buka", places: "Lokasi", recent: "Terakhir", none: "Tidak ada folder di sini",
    first: (n) => `Menampilkan ${fmtInt(n)} folder pertama. Ketik path untuk masuk lebih jauh.`, hidden: "Tampilkan folder tersembunyi",
  },
);

/** What the browser points at: the folder shown and the highlighted sub-folder (null when none). */
export interface BrowserState { dir: string; home: string; selected: FolderEntry | null }

interface Props {
  /** Folder to show first (`~` allowed; empty = home). */
  start: string;
  onState: (s: BrowserState | null) => void;
  label: string;
}

function PlaceList({ title, recent, places, current, home, go }: { title: string; recent?: boolean; places: Place[]; current: string; home: string; go: (p: string) => void }) {
  if (places.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-px max-sm:contents">
      <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-fg-subtle max-sm:hidden">{title}</h3>
      {places.map((p) => (
        <button key={`${title}:${p.path}`} type="button" title={tildePath(p.path, home)} aria-current={p.path === current ? "location" : undefined} onClick={() => go(p.path)}
          className={cn(PLACE, "aria-[current=location]:bg-accent max-sm:w-auto max-sm:flex-none max-sm:border")}>
          {p.name === "Home" ? <House aria-hidden className="size-4 flex-none text-muted-foreground" /> : recent ? <History aria-hidden className="size-4 flex-none text-muted-foreground" /> : <Folder aria-hidden className="size-4 flex-none text-muted-foreground" />}
          <span className="truncate">{p.name}</span>
        </button>
      ))}
    </section>
  );
}

/** Finder-style folder browser: quick places, breadcrumb, a typed or pasted path, Show hidden, and a keyboard listbox of sub-folders. */
export function FolderBrowser({ start, onState, label }: Props) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [typed, setTyped] = useState(start);
  const [hidden, setHidden] = useState(false);
  const [active, setActive] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refused, setRefused] = useState(false);
  const { local } = useDashboardPlace();
  const list = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const id = useId();

  const load = (path: string, showHidden = hidden) => {
    const n = ++seq.current;
    setLoading(true);
    browseFolders(path, showHidden).then((l) => {
      if (n !== seq.current) return;
      setListing(l);
      setTyped(tildePath(l.path, l.home));
      setActive(-1);
      setError(null);
    }, (e: unknown) => { if (n !== seq.current) return; if (isLocalOnly(e)) setRefused(true); else setError(whyFailed(e)); }).finally(() => n === seq.current && setLoading(false));
  };
  useEffect(() => load(start), []); // the first listing only; later ones follow clicks
  const entries = listing?.entries ?? [];
  const selected = entries[active] ?? null;
  useEffect(() => onState(listing ? { dir: listing.path, home: listing.home, selected } : null), [listing, selected]); // onState is the caller's setter
  useEffect(() => { if (active >= 0) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: "nearest" }); }, [active, id]);

  const onKey = (e: KeyboardEvent) => {
    const to = moveIndex(active, e.key, entries.length);
    if (to !== null) { e.preventDefault(); setActive(to); return; }
    if (e.key === "ArrowRight" && selected) { e.preventDefault(); load(selected.path); }
    else if ((e.key === "ArrowLeft" || e.key === "Backspace") && listing?.parent) { e.preventDefault(); load(listing.parent); }
    else if (e.key === "Enter" && selected) { e.preventDefault(); load(selected.path); }
    else if (e.key.length === 1 && /\S/.test(e.key)) {
      const i = entries.findIndex((x) => x.name.toLowerCase().startsWith(e.key.toLowerCase()));
      if (i >= 0) setActive(i);
    }
  };
  const home = listing?.home ?? "";
  const t = SAY();
  if (local === false || refused) return <RemoteOnly what={t.browsing} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); load(typed.trim()); }}>
        <input aria-label={t.path} value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" placeholder="~/Documents"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 font-mono text-[13px] outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 max-sm:h-11 dark:bg-input/30" />
        <button type="submit" className={`h-8 rounded-md border px-3 text-sm hover:bg-accent max-sm:h-11 ${FOCUS}`}>{t.go}</button>
      </form>
      <div className="flex min-h-0 flex-1 gap-2 max-sm:flex-col">
        <nav aria-label={t.places}className="flex w-40 flex-none flex-col overflow-y-auto border-r pr-2 max-sm:w-full max-sm:flex-row max-sm:gap-1 max-sm:overflow-x-auto max-sm:border-r-0 max-sm:border-b max-sm:pr-0 max-sm:pb-2">
          <PlaceList title={t.places} places={listing?.places ?? []} current={listing?.path ?? ""} home={home} go={load} />
          <PlaceList title={t.recent} recent places={listing?.recent ?? []} current={listing?.path ?? ""} home={home} go={load} />
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1">
          <ol aria-label={t.path} className="flex min-h-8 flex-wrap items-center gap-0.5 text-sm">
            {listing && crumbs(listing.path, home).map((c, i, all) => (
              <li key={c.path} className="flex items-center gap-0.5">
                {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />}
                <button type="button" aria-current={i === all.length - 1 ? "location" : undefined} onClick={() => load(c.path)}
                  className={`rounded px-1 py-0.5 hover:bg-accent aria-[current=location]:font-medium max-sm:min-h-11 ${FOCUS}`}>{c.name}</button>
              </li>
            ))}
          </ol>
          <div ref={list} role="listbox" tabIndex={0} aria-label={label} aria-busy={loading} aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined} onKeyDown={onKey}
            onFocus={() => { if (active < 0 && entries.length) setActive(0); }}
            className={`min-h-40 flex-1 overflow-y-auto rounded-md border bg-background p-1 ${FOCUS}`}>
            {entries.map((e, i) => (
              <div key={e.path + e.name} id={`${id}-${i}`} role="option" aria-selected={i === active} onClick={() => { if (i === active) load(e.path); else { setActive(i); list.current?.focus(); } }}
                className={cn("flex min-h-11 cursor-default items-center gap-2 rounded px-2 text-sm select-none sm:min-h-8", i === active ? "bg-accent text-accent-foreground ring-1 ring-ring/40 ring-inset" : "hover:bg-surface-hover", e.hidden && "text-muted-foreground")}>
                {e.git ? <FolderGit2 aria-hidden className="size-4 flex-none text-primary" /> : <Folder aria-hidden className="size-4 flex-none text-muted-foreground" />}
                <span className="min-w-0 flex-1 truncate">{e.name}</span>
                {e.git && <span className="rounded bg-foreground/[0.06] px-1.5 text-[11px] text-muted-foreground">git</span>}
                <ChevronRight aria-hidden className="size-4 flex-none text-muted-foreground" />
              </div>
            ))}
            {!listing && error && <p className="px-2 py-3 text-sm text-muted-foreground">{error}</p>}
            {listing && entries.length === 0 && !error && <p className="flex items-center gap-2 px-2 py-3 text-sm text-muted-foreground"><FolderOpen aria-hidden className="size-4" />{t.none}</p>}
            {listing?.truncated && <p className="px-2 py-2 text-xs text-muted-foreground">{t.first(entries.length)}</p>}
          </div>
          <div className="flex items-center justify-between gap-2">
            <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
              <input type="checkbox" checked={hidden} onChange={(e) => { setHidden(e.target.checked); if (listing) load(listing.path, e.target.checked); }} className="size-4 accent-primary" />
              {t.hidden}
            </label>
            {error && <p role="alert" className="min-w-0 text-right text-xs text-tone-danger-fg">{error}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
