import { useEffect, useId, useMemo, useRef, type Dispatch, type KeyboardEvent } from "react";
import { Keyboard } from "lucide-react";
import { openShortcuts } from "@/components/shortcuts.sheet.tsx";
import { isMac, SAY } from "@/components/command.palette.tsx";
import { useSleep } from "@/lib/sleep.live.ts";
import { useVerbLists, verbItems, type VerbToast } from "@/lib/palette.verbs.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar }from "@/components/agent.avatar.tsx";
import { HitLine } from "@/components/chat.hit.line.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { usePaletteFound } from "@/lib/palette.found.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf } from "@/lib/divisions.view.ts";
import { NAV_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { paletteActions } from "@/lib/palette.actions.ts";
import { groupItems, mergeItems, usePaletteData, type PaletteGroup, type PaletteItem } from "@/lib/palette.sources.ts";
import { shortcutGroupLabel } from "@/lib/palette.shortcuts.ts";
import type { PaletteAction, PaletteState } from "@/lib/palette.state.ts";
import { REFOCUS_EVENT } from "@/lib/settings.routes.ts";

/** The row's lead: a bot face, a tinted division tile, or the page/session icon. */
function Lead({ item }: { item: PaletteItem }) {
  if (item.face) return <AgentAvatar role={item.face.name} manager={item.face.manager} icon={item.face.icon} size={24} decorative />;
  const Icon = item.group === "Divisions" ? NAV_ICON.divisions : item.icon ?? UI_ICON.search;
  return (
    <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-md", item.group === "Divisions" ? colorOf(item) : "text-muted-foreground")}>
      <Icon className="size-4" />
    </span>
  );
}

const Kbd = ({ children }: { children: string }) => <kbd className="rounded-sm bg-muted px-1 font-mono text-[11px]">{children}</kbd>;

/** The way to the shortcuts for who does not know `?` yet. */
const shortcutsRow = (): PaletteItem => ({ id: "act:shortcuts", group: "Actions", label: SAY().showShortcuts, href: "", keywords: "show shortcuts keyboard keys help", words: "tampilkan pintasan bantuan papan ketik", shortcut: "?", icon: Keyboard, run: openShortcuts });

/** What the open palette shows. Its own file, so its search code is downloaded after first paint (command.palette.tsx). */
export function PaletteBody({ state, dispatch, notify }: { state: PaletteState; dispatch: Dispatch<PaletteAction>; notify: (t: VerbToast) => void }) {
  const id = useId();
  const data = usePaletteData(state.query);
  const { managers, team } = data;
  const found = usePaletteFound(state.query, managers, data.sessions, notify);
  const failed = data.failed || found.failed;
  const t = SAY();
  const actions = useMemo(() => [...paletteActions(), shortcutsRow()], []);
  const lists = useVerbLists(state.query);
  const sleep = useSleep().state;
  const verbs = useMemo(() => verbItems(state.query, { now: new Date(), ...lists, sleep, mac: isMac(), notify }), [state.query, lists, sleep, notify]);
  const items = useMemo(() => mergeItems(state.query, managers, found.items, team, actions, verbs), [state.query, managers, found.items, team, actions, verbs]);
  /** Enter came before the first result: it opens as soon as it is here. */
  const eager = useRef(false);
  useEffect(() => { eager.current = false; }, [state.query]);
  useEffect(() => { if (eager.current && !found.busy) { eager.current = false; go(0); } }, [items, found.busy]);
  const active = Math.min(state.active, items.length - 1);
  const listRef = useRef<HTMLDivElement>(null);
  const optId = (i: number) => `${id}-opt-${i}`;
  useEffect(() => { listRef.current?.querySelector(`[id="${optId(active)}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [active]);
  const go = (i: number) => {
    const it = items[i];
    if (!it) return;
    dispatch({ type: "close" });
    if (it.run) it.run();
    else if (location.hash === it.href) dispatchEvent(new Event(REFOCUS_EVENT)); // same address: no hashchange, so show its ?focus= again
    else location.hash = it.href;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); dispatch({ type: "move", dir: e.key === "ArrowDown" ? 1 : -1, count: items.length }); }
    else if (e.key === "Enter") { e.preventDefault(); if (items.length) go(active); else eager.current = found.busy; }
  };
  const headOf = (group: PaletteGroup): string => (group === "Shortcuts" ? shortcutGroupLabel() : t.groups[group]);
  const nothing = found.busy ? t.searching : found.reading || t.nothing;
  return (
    <div className="flex max-h-[min(32rem,80dvh)] flex-col">
      <input
        autoFocus
        role="combobox"
        aria-label={t.field}
        aria-autocomplete="list"
        aria-expanded={items.length > 0}
        aria-controls={`${id}-list`}
        aria-activedescendant={items.length ? optId(active) : undefined}
        value={state.query}
        onChange={(e) => dispatch({ type: "query", query: e.target.value })}
        onKeyDown={onKey}
        placeholder={t.placeholder}
        className="h-12 shrink-0 border-b bg-transparent px-4 text-sm outline-hidden placeholder:text-muted-foreground"
      />
      <div ref={listRef} className="overflow-y-auto p-1">
        <div id={`${id}-list`} role="listbox" aria-label={t.results}>
          {groupItems(items).map(({ group, rows }) => (
            <div key={group} role="group" aria-label={headOf(group)}>
              <div aria-hidden className="px-3 pt-2 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{headOf(group)}</div>
              {rows.map(({ item, index }) => (
                <div
                  key={item.id}
                  id={optId(index)}
                  role="option"
                  aria-selected={index === active}
                  onClick={() => go(index)}
                  className={cn("flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md px-3 text-sm hover:bg-surface-hover", index === active && "bg-surface-hover", item.said && "py-1.5")}
                >
                  <span className="flex min-w-0 items-center gap-2.5"><Lead item={item} />
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{item.label}</span>
                      {item.said && <span className="line-clamp-2 text-xs text-muted-foreground"><HitLine {...item.said} /></span>}
                    </span>
                  </span>
                  <span className={cn("flex min-w-0 shrink-0 items-center gap-2", item.said && "self-start pt-0.5")}>
                    {item.hint && <span className="max-w-32 min-w-0 truncate text-xs text-muted-foreground sm:max-w-48">{item.hint}</span>}
                    {item.at && <span className="text-xs text-muted-foreground"><RelativeTime iso={item.at} /></span>}
                    {item.shortcut && <kbd aria-hidden className="shrink-0 rounded-sm bg-muted px-1 font-mono text-[11px] text-muted-foreground max-sm:hidden">{item.shortcut}</kbd>}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
        <p role="status" className={items.length ? "sr-only" : "px-3 py-6 text-center text-sm text-muted-foreground"}>
          {!items.length && found.busy && <ActMark act="look" className="mr-1.5 align-middle" />}
          {items.length ? t.count(items.length) : nothing}
          {failed && ` ${t.partial}`}
        </p>
        {items.length > 0 && (found.reading || failed) && <p aria-hidden className="px-3 py-2 text-xs text-muted-foreground">{found.reading || t.partial}</p>}
      </div>
      <div aria-hidden className="flex shrink-0 items-center gap-4 border-t px-4 py-2 text-[11px] text-muted-foreground max-sm:hidden">
        <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> {t.move}</span>
        <span className="flex items-center gap-1"><Kbd>↵</Kbd> {t.open}</span>
        <span className="flex items-center gap-1"><Kbd>esc</Kbd> {t.close}</span>
      </div>
    </div>
  );
}
