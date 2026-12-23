import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { AudioLines, FileText, ListFilter, Mic, Search, X, type LucideIcon } from "lucide-react";
import { authorName } from "../../notes/notes.author.ts";
import { GLOBAL_PROJECT, NOTE_KINDS, type NoteFacets, type NoteKind } from "../../notes/notes.types.ts";
import type { EmptyStateProps } from "@/components/empty.state.tsx";
import { BY_LABEL, FILTER_CHIP, NoteAuthorOptions, type ManagerNameOf } from "@/components/notes.author.tsx";
import type { ListSurface } from "@/components/notes.group.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { ScrollFade } from "@/components/ui/scroll.fade.tsx";
import { Select } from "@/components/ui/select.tsx";
import { cn } from "@/lib/cn.ts";
import { isTyping } from "@/lib/memory.model.ts";
import { SEARCH_DELAY_MS } from "@/lib/notes.list.use.ts";
import { GROUP_BYS, isFiltered, KIND_LABEL, NO_FILTER, projectNamer, projectOptions, projectSlug, type GroupBy, type NoteFilter } from "@/lib/notes.view.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";

// The one filter area of a note list: search with the Filter button, the kinds with their counts, and the active filters. Used by the Notes page and the floating panel.

/** The look of each kind: its icon, what one note of it is called, and the tint of its tile. */
const KIND_LOOK: Readonly<Record<NoteKind, { icon: LucideIcon; one: string; tile: string }>> = {
  recording: { icon: AudioLines, one: "Recording", tile: "bg-role-1-bg text-role-1-fg" },
  voice: { icon: Mic, one: "Voice note", tile: "bg-role-4-bg text-role-4-fg" },
  text: { icon: FileText, one: "Text note", tile: "bg-tone-neutral-bg text-tone-neutral-fg" },
};

/** What a note is, at a glance: the icon of its kind on a small tinted tile. */
export function NoteKindIcon({ kind, className }: { kind: NoteKind; className?: string }) {
  const { icon: Icon, one, tile } = KIND_LOOK[kind];
  return <span role="img" aria-label={one} title={one} className={cn("inline-flex size-7 shrink-0 items-center justify-center rounded-md [&_svg]:size-4", tile, className)}><Icon aria-hidden /></span>;
}

type Change = (patch: Partial<NoteFilter>) => void;

/** All / Recordings / Voice / Text as one choice, each with how many notes it would show; scrolls sideways when it doesn't fit. */
function KindChips({ kind, counts, onChange }: { kind: NoteKind | null; counts?: Readonly<Record<NoteKind, number>>; onChange: Change }) {
  const total = counts && NOTE_KINDS.reduce((n, k) => n + counts[k], 0);
  const chip = (k: NoteKind | null, label: string, count: number | undefined, Icon?: LucideIcon) => (
    <button key={label} type="button" aria-pressed={k === kind} onClick={() => onChange({ kind: k === kind ? null : k })} className={cn(FILTER_CHIP, "px-2")}>
      {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}{label}{count !== undefined && <span className="tabular-nums">{count}</span>}
    </button>
  );
  return (
    <ScrollFade keep={kind ? "[aria-pressed=true]" : undefined} keepKey={kind ?? undefined}>
      <div role="group" aria-label="Kind of note" className="flex w-max gap-1">
        {chip(null, "All", total)}
        {NOTE_KINDS.map((k) => chip(k, KIND_LABEL[k], counts?.[k], KIND_LOOK[k].icon))}
      </div>
    </ScrollFade>
  );
}

/** The search field. It keeps what is typed and passes it on after a short pause; `/` moves here, Esc clears it. */
function SearchBox({ q, surface, onChange }: { q: string; surface: ListSurface; onChange: Change }) {
  const [text, setText] = useState(q);
  const box = useRef<HTMLInputElement>(null);
  const sent = useRef(q);
  const change = useRef(onChange);
  change.current = onChange;
  // Changed elsewhere (Clear all, Back, a link): show that. What this field sent itself must not undo newer typing.
  useEffect(() => { if (q !== sent.current) { sent.current = q; setText(q); } }, [q]);
  useEffect(() => {
    if (text === sent.current) return;
    const t = setTimeout(() => { sent.current = text; change.current({ q: text }); }, text ? SEARCH_DELAY_MS : 0);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector("dialog[open]")) return;
      // The page and the floating panel can both be open: the panel takes the key only while focus is inside it.
      const inPanel = e.target instanceof Element ? e.target.closest("[role=dialog]") : null;
      if (inPanel ? !inPanel.contains(box.current) : surface === "panel") return;
      e.preventDefault();
      box.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [surface]);
  return (
    <div className="relative min-w-0 flex-1">
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input ref={box} type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search notes" aria-label="Search notes" aria-keyshortcuts="/" className="pl-9"
        onKeyDown={(e) => { if (e.key === "Escape" && text) { e.preventDefault(); e.stopPropagation(); setText(""); } }} />
    </div>
  );
}

const GROUP_LABEL: Readonly<Record<GroupBy, string>> = { date: "Date", kind: "Kind", tag: "Tag", project: "Project" };
/** With more tags than this the list gets its own search. */
const TAG_SEARCH_MIN = 12;
const ALL = "all";
const GLOBAL = "global";

function Block({ title, children }: { title: string; children: ReactNode }) {
  return <div className="flex flex-col gap-2 px-3 py-3"><h4 className="m-0 text-meta font-semibold text-foreground">{title}</h4>{children}</div>;
}

function TagOptions({ tag, tags, counted, onChange }: { tag: string | null; tags: readonly { tag: string; count: number }[]; counted: boolean; onChange: Change }) {
  const [term, setTerm] = useState("");
  const all = tag && !tags.some((t) => t.tag === tag) ? [{ tag, count: 0 }, ...tags] : tags;
  const word = term.trim().replace(/^#/, "").toLowerCase();
  const shown = all.filter((t) => t.tag.toLowerCase().includes(word));
  return (
    <>
      {all.length > TAG_SEARCH_MIN && <Input type="search" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Find a tag" placeholder="Find a tag" className="h-8" />}
      <div role="group" aria-label="Tag" className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
        {shown.map((t) => (
          <button key={t.tag} type="button" aria-pressed={t.tag === tag} onClick={() => onChange({ tag: t.tag === tag ? null : t.tag })} className={cn(FILTER_CHIP, "max-w-full")}>
            <span className="truncate">#{t.tag}</span>{counted && <span className="tabular-nums">{t.count}</span>}
          </button>
        ))}
        {shown.length === 0 && <p className="text-meta text-muted-foreground">No tag matches.</p>}
      </div>
    </>
  );
}

export interface NoteFilterBarProps {
  filter: NoteFilter;
  onFilter: Change;
  /** Counts from the host; without them the choices show no numbers. */
  facets?: NoteFacets;
  /** The tags to offer when there are no facets. */
  tags: readonly { tag: string; count: number }[];
  authors: readonly string[];
  roots: readonly WorkspaceRoot[];
  nameOf: ManagerNameOf;
  by: GroupBy;
  onGroupBy: (by: GroupBy) => void;
  surface: ListSurface;
}

/** Project, Written by, Tag and Group by behind one button; it stays open while you choose. */
function FilterPopover({ filter, onFilter, facets, tags, authors, roots, by, onGroupBy, active }: Omit<NoteFilterBarProps, "nameOf" | "surface"> & { active: number }) {
  const { scope } = filter;
  const projects = projectOptions(roots, facets, scope);
  const value = scope.kind === "project" ? projects.find((p) => projectSlug(p.id) === projectSlug(scope.id))?.id : scope.kind === "global" ? GLOBAL : ALL;
  const named = (name: string, count: number | undefined) => (count === undefined ? name : `${name} (${count})`);
  const allTags = facets?.tags ?? tags;
  // Esc closes only this: without the stop, the floating panel under it would close too.
  const onKeyDown = (e: KeyboardEvent) => { if (e.key === "Escape") e.stopPropagation(); };
  return (
    <Popover label="Filter and group notes" align="end" trigger={(p) => (
      <Button type="button" variant="outline" {...p} aria-label={active ? `Filter, ${active} on` : "Filter"} className={cn("aria-expanded:bg-accent px-3 has-[>svg]:px-2.5", active > 0 && SELECTED_BUTTON)}>
        <ListFilter aria-hidden />Filter{active > 0 && <span className="tabular-nums">{active}</span>}
      </Button>
    )}>
      <div onKeyDown={onKeyDown} className="flex w-80 max-w-full flex-col divide-y">
        <Block title="Project">
          <Select label="Project" value={value} onChange={(e) => { const v = e.target.value; onFilter({ scope: v === ALL ? { kind: "all" } : v === GLOBAL ? { kind: "global" } : { kind: "project", id: v } }); }}>
            <option value={ALL}>All projects</option>
            <option value={GLOBAL}>{named("Global", facets && (facets.projects.find((p) => p.project === GLOBAL_PROJECT)?.count ?? 0))}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{named(p.name, p.count)}</option>)}
          </Select>
        </Block>
        <Block title="Written by"><NoteAuthorOptions by={filter.by} author={filter.author} authors={authors} counts={facets?.by} onChange={onFilter} /></Block>
        {(allTags.length > 0 || filter.tag) && <Block title="Tag"><TagOptions tag={filter.tag} tags={allTags} counted={!!facets} onChange={onFilter} /></Block>}
        <Block title="Group by">
          <div role="group" aria-label="Group by" className="flex flex-wrap gap-1.5">
            {GROUP_BYS.map((g) => <button key={g} type="button" aria-pressed={g === by} onClick={() => onGroupBy(g)} className={FILTER_CHIP}>{GROUP_LABEL[g]}</button>)}
          </div>
        </Block>
        <div className="sticky bottom-0 flex items-center justify-between gap-2 bg-popover p-2">
          <Button type="button" size="sm" variant="ghost" disabled={!isFiltered(filter)} onClick={() => onFilter(NO_FILTER)}>Clear all</Button>
          <Button type="button" size="sm" onClick={(e) => e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover()}>Done</Button>
        </div>
      </div>
    </Popover>
  );
}

interface ActiveFilter { id: string; label: string; off: Partial<NoteFilter> }
/** The filters set in the popover, each with what takes it off. The kind and the search show their own state. */
export function activeFilters(f: NoteFilter, roots: readonly WorkspaceRoot[], nameOf: ManagerNameOf): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  if (f.scope.kind === "global") out.push({ id: "scope", label: "Global", off: { scope: NO_FILTER.scope } });
  if (f.scope.kind === "project") out.push({ id: "scope", label: projectNamer(roots)(f.scope.id), off: { scope: NO_FILTER.scope } });
  if (f.by) out.push({ id: "by", label: `By ${BY_LABEL[f.by].toLowerCase()}`, off: { by: null } });
  if (f.author) out.push({ id: "author", label: `By ${authorName(f.author, nameOf)}`, off: { author: null } });
  if (f.tag) out.push({ id: "tag", label: `#${f.tag}`, off: { tag: null } });
  return out;
}

/** Search and Filter, the kinds, and a chip for each active filter with Clear all. */
export function NoteFilterBar(p: NoteFilterBarProps) {
  const { filter, onFilter, facets, roots, nameOf, surface } = p;
  const active = activeFilters(filter, roots, nameOf);
  return (
    <div role="search" aria-label="Find notes" className="flex min-w-0 flex-none flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <SearchBox q={filter.q} surface={surface} onChange={onFilter} />
        <FilterPopover {...p} active={active.length} />
      </div>
      <KindChips kind={filter.kind} counts={facets?.kind} onChange={onFilter} />
      {active.length > 0 && (
        <div role="group" aria-label="Active filters" className="flex min-w-0 flex-wrap items-center gap-1">
          {active.map((a) => (
            <button key={a.id} type="button" aria-label={`Remove filter: ${a.label}`} title={a.label} onClick={() => onFilter(a.off)}
              className="focus-ring-inset inline-flex min-h-6 max-w-48 min-w-0 items-center gap-1 rounded-md bg-muted pr-1 pl-2 text-meta text-foreground hover:bg-tone-neutral-border/60 max-sm:min-h-touch max-sm:pr-2.5 max-sm:pl-3">
              <span className="truncate">{a.label}</span><X aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          ))}
          <button type="button" onClick={() => onFilter(NO_FILTER)} className="focus-ring-inset min-h-6 rounded-md px-2 text-meta font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:min-h-touch">Clear all</button>
        </div>
      )}
    </div>
  );
}

/** What an empty list says: why it is empty with these filters, and the way on. */
export function emptyNotes(f: NoteFilter, roots: readonly WorkspaceRoot[], nameOf: ManagerNameOf, on: { onClear: () => void; onNew?: () => void }): Omit<EmptyStateProps, "size"> {
  const others = [...activeFilters(f, roots, nameOf).map((a) => a.label), ...(f.q.trim() ? [`“${f.q.trim()}”`] : [])];
  if (!others.length) {
    if (f.kind === "voice") return { icon: Mic, title: "No voice notes yet", line: "Notes you speak with the mic in a note appear here.", secondary: { label: "Show all notes", onClick: on.onClear } };
    if (f.kind === "recording") return { icon: AudioLines, title: "No recordings yet", line: "Press Record to keep a conversation with its text and a summary.", secondary: { label: "Show all notes", onClick: on.onClear } };
    return { title: "No notes yet", line: "Jot down ideas, meeting notes and decisions; your managers can write here too.", action: on.onNew ? { label: "New note", onClick: on.onNew } : undefined };
  }
  const all = [...(f.kind ? [KIND_LABEL[f.kind]] : []), ...others];
  return { icon: Search, title: "No notes match", line: `Nothing fits ${all.join(" + ")}.`, secondary: { label: "Clear all", onClick: on.onClear } };
}
