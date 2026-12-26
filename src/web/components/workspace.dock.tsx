import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from "react";
import { RailVerdict } from "@/components/central.today.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { countText, DockCard, dockCardDomId, type CardView } from "@/components/workspace.dock.cards.tsx";
import { useCards, type DockData } from "@/components/workspace.dock.data.tsx";
import { DockTile } from "@/components/workspace.dock.tile.tsx";
import { NeedsListedTile } from "@/components/workspace.dock.needs.tile.tsx";
import { CardControls, CardMenu, ON_HOVER } from "@/components/workspace.dock.menu.tsx";
import { useKeptBlocks } from "@/components/workspace.dock.kept.ts";
import { mineCard } from "@/components/workspace.dock.mine.tsx";
import { Headline } from "@/components/workspace.dock.headline.tsx";
import { SessionLine } from "@/components/workspace.dock.session.tsx";
import { findVideo, useVideo, videoSeen } from "@/lib/video.widget.ts";
import { FIND_WORDS, useCardSearch } from "@/components/search.results.tsx";
import { TokenSaverLine } from "@/components/workspace.dock.saver.tsx";
import { SuggestionLine } from "@/components/workspace.dock.suggestion.tsx";
import { DockResizeHandle, useDockWidth } from "@/components/dock.resize.tsx";
import { ExpandedOverlay, expandButtonId } from "@/components/dock.expand.tsx";
import { ExpandedBody } from "@/components/dock.expanded.body.tsx";
import { ViewToggle } from "@/components/files.toolbar.tsx";
import { OverviewHeader } from "@/components/workspace.dock.customize.tsx";
import { cn } from "@/lib/cn.ts";
import { DOCK_PAIR } from "@/lib/workspace.dock.order.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { useHeld } from "@/lib/held.use.ts";
import { useDockOrder } from "@/lib/workspace.dock.reorder.ts";
import { placeOf, serverGone, spans, weightOf, widgetState } from "@/lib/workspace.dock.rule.ts";
import { useSettled } from "@/lib/workspace.dock.settle.ts";
import { useUnusedWidget } from "@/lib/workspace.dock.usage.ts";
import { verdict } from "@/lib/workspace.dock.verdict.ts";
import { CHAT_MIN_PX, DOCK_ID, dockTitles, readCollapsed, readOpenTiles, writeCollapsed, writeOpenTiles, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

export type { DockData };

const SAY = words(
  {
    overview: "Overview", mine: "My work", nothing: "Nothing now", unknown: "Couldn't check", hidden: (title: string) => `${title} hidden`, allHidden: "All widgets are hidden. Use Customize widgets to show them again.",
    gone: (at: string | null) => `claude-manager does not answer. ${at ? `This is as of ${at}.` : "Nothing could be read yet."} Trying again…`,
  },
  {
    overview: "Overview", mine: "Pekerjaan saya", nothing: "Belum ada", unknown: "Tidak bisa memeriksa", hidden: (title) => `${title} disembunyikan`, allHidden: "Semua widget disembunyikan. Buka Atur widget untuk menampilkannya lagi.",
    gone: (at) => `claude-manager tidak merespons. ${at ? `Ini data per ${at}.` : "Belum ada data yang bisa dibaca."} Mencoba lagi…`,
  },
);

/** Moves the focus to what runs: the Working now card, opened; with nothing running to the column's first control, at its top. */
export function focusWorkingCard(): void {
  const card = document.getElementById(dockCardDomId("now"));
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" as const : "smooth" as const;
  if (!(card instanceof HTMLDetailsElement)) { document.getElementById(DOCK_ID)?.querySelector<HTMLElement>("summary, button")?.focus({ preventScroll: true }); return; }
  card.open = true;
  card.scrollIntoView({ block: "nearest", behavior });
  card.querySelector("summary")?.focus({ preventScroll: true });
}

/** An explicit request to focus the Working now card, and the callback once it is done. */
interface DockFocus { focus?: boolean; onFocused?: () => void }

/** The one message when nobody answers: how old everything below is. The page tries again by itself. */
export const ServerGone = ({ since }: { since: number | null }) => (
  <p role="status" className="rounded-lg bg-tone-warning-bg px-3 py-2 text-xs text-tone-warning-fg">
    {SAY().gone(since ? clockAt(since) : null)}
  </p>
);

/**
 * The Overview: its title row with this chat's numbers and Customize widgets, the headline, then every card he did not hide: one with
 * news is a full-width block, every other one a tile with one live fact. New blocks join when he looks away. Blocks collapse and tiles
 * open one by one (remembered); both expand into a large layer (docked only: the drawer is modal already). `focus` (an explicit
 * request) moves the focus to Working now once.
 */
function DockCards({ docked, box, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean; box: RefObject<HTMLElement | null> }) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [opened, setOpened] = useState(readOpenTiles);
  const layer = useHeld<DockCardId | null>("ui:dock.expanded");
  const expanded = layer.data ?? null;
  const setExpanded = layer.hold;
  // The card just hidden from its menu, while Undo is offered.
  const [hid, setHid] = useState<{ text: string; ids: DockCardId[]; kept: DockCardId[] } | null>(null);
  const closeHid = useCallback(() => setHid(null), []);
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => {
    if (!focus) return;
    const f = requestAnimationFrame(() => { focusWorkingCard(); onFocused?.(); });
    return () => cancelAnimationFrame(f);
  }, [focus, onFocused]);
  const { order, hidden, kept, said: moved, reorderFor, step, show, reset, changed } = useDockOrder();
  const video = useVideo();
  useEffect(() => void findVideo(), []);
  // Asked for again: a widget he had hidden or closed shows the video he wants to see.
  useEffect(() => {
    if (!video.asked) return;
    if (hidden.includes("video")) show("video", true, false);
    if (collapsed.includes("video")) {
      const list = collapsed.filter((x) => x !== "video");
      writeCollapsed(list);
      setCollapsed(list);
    }
    videoSeen();
  }, [video.asked, hidden, collapsed, show]);
  const available = order.filter((id) => (id !== "files" || !!data.files) && (id !== "video" || !!video.site));
  const visible = available.filter((id) => !hidden.includes(id));
  const { cards, prefs, journeys, brief, due, reminders, stuck, working, waiting: waits } = useCards(data, (id) => !visible.includes(id), docked, !opened.includes("browser"));
  // The expanded layer's own search, apart from the card's behind it.
  const bigSearch = useCardSearch(expanded === "work" ? FIND_WORDS().tasks : FIND_WORDS().requests);
  const bigSearched = expanded === "requests" ? !!data.root : expanded === "work" && !!data.board?.steps.length;
  const t = SAY();
  const titles = dockTitles();
  // Tasks and My requests are one card, "My work", under the id that comes first.
  const [lead, partner] = visible.filter((id) => DOCK_PAIR.includes(id));
  const parts = (id: DockCardId): DockCardId[] => (id === lead && partner ? [id, partner] : [id]);
  const list = visible.filter((id) => id !== partner);
  const views = new Map<DockCardId, CardView>(list.map((id) => [id, DOCK_PAIR.includes(id)
    ? mineCard(visible.includes("work") ? cards.work : undefined, visible.includes("requests") ? { ...cards.requests, journeys } : undefined)
    : cards[id]]));
  const view = (id: DockCardId) => views.get(id)!;
  const titleOf = (id: DockCardId) => (id === lead && partner ? t.mine : titles[id]);
  const place = (id: DockCardId) => placeOf(view(id).facts, id !== "needs" || kept.includes(id));
  const gone = serverGone(visible.map((id) => cards[id].facts));
  const wanted = list.filter((id) => place(id) !== "none");
  // On Central the rail's "Today" says and lists what waits (central.today.tsx): the same question is asked once.
  const inRail = useContext(RailVerdict);
  const listed = (id: DockCardId) => inRail && id === "needs" && brief.count > 0;
  const { was, note } = useKeptBlocks(data.run.managerId);
  const blocks = wanted.filter((id) => !listed(id) && weightOf(id, view(id).facts, was.includes(id)) === "block");
  useEffect(() => note(list.map((id) => ({ id, facts: view(id).facts, block: blocks.includes(id) }))));
  const keep = [...kept, "video" as const, ...(partner && kept.includes(partner) ? [lead!] : [])];
  const { shown: settled, waiting, join } = useSettled(box, blocks, keep, !visible.some((id) => cards[id].facts.loading));
  const shown = list.filter((id) => settled.includes(id) && !listed(id));
  const tiles = wanted.filter((id) => !shown.includes(id));
  const drawn = [...shown, ...tiles];
  const unused = useUnusedWidget(box, drawn, [...kept, "video"]);
  // A block is closed when each of its parts with something to say was closed.
  const isOpen = (id: DockCardId) => {
    if (!shown.includes(id)) return parts(id).some((p) => opened.includes(p));
    const speaking = parts(id).filter((p) => cards[p].facts.content);
    return !(speaking.length ? speaking : parts(id)).every((p) => collapsed.includes(p));
  };
  const toggle = (id: DockCardId, open: boolean) => {
    const ids = parts(id);
    const without = (c: readonly DockCardId[]) => c.filter((x) => !ids.includes(x));
    if (shown.includes(id)) setCollapsed((c) => { const next = open ? without(c) : [...without(c), ...ids]; writeCollapsed(next); return next; });
    else setOpened((o) => { const next = open ? [...without(o), ...ids] : without(o); writeOpenTiles(next); return next; });
  };
  const full = spans(tiles.map((id) => ({ id, wide: !listed(id) && isOpen(id) })));
  /** A tile's one live fact: never "nothing" while that is not known. */
  const fact = (id: DockCardId): string | undefined => {
    const { facts, meta, count, unread } = view(id);
    if (facts.loading) return unread;
    if (facts.fail && (!facts.fail.offline || !facts.content)) return t.unknown;
    return meta || (count && count.n > 0 ? `${countText(count)} ${count.n === 1 ? count.one : count.many}` : t.nothing);
  };
  const menu = (id: DockCardId) => (
    <CardMenu id={id} title={titleOf(id)} action={view(id).action}
      reorder={reorderFor(id, shown.includes(id) ? shown : tiles)}
      expand={docked && id !== "needs" && id !== "since" && id !== "video" ? parts(id).map((p) => ({ title: titles[p], open: () => setExpanded(p) })) : undefined}
      onHide={id === "needs" ? undefined : () => hide(parts(id), titleOf(id))} />
  );
  const hide = (ids: DockCardId[], title: string) => {
    setHid({ text: t.hidden(title), ids, kept: ids.filter((x) => kept.includes(x)) });
    show(ids, false);
  };
  const closeExpanded = () => {
    // The pair's second card has no button of its own: the focus goes back to the one of the card they share.
    if (expanded === partner && lead) requestAnimationFrame(() => document.getElementById(expandButtonId(lead))?.focus());
    setExpanded(null);
    bigSearch.close();
  };
  const states = Object.fromEntries(visible.map((id) => {
    const on = id === partner ? lead! : id;
    return [id, widgetState(drawn.includes(on) && placeOf(cards[id].facts, id !== "needs" || kept.includes(id)) === "card", waiting.includes(on), cards[id].facts.loading || cards[id].facts.unread)];
  }));
  // Nothing to speak of at all: no card has something to show, nothing was spent, no step on the board.
  const empty = !available.some((id) => cards[id].facts.content && !cards[id].facts.still) && !((data.session.costUsd ?? 0) > 0) && !data.board?.steps.length && !brief.foot;
  const headline = gone ? <ServerGone since={gone.since} /> : inRail ? null : (
    <Headline onLeave={data.onLeave} {...verdict({ waits: Math.max(brief.count, waits), working, due, stuck, reminders, allClear: brief.allClear, loading: brief.loading, empty, readOnly: data.run.readOnly === true, note: brief.note })} />
  );
  const line = !hidden.includes("session") && <SessionLine chat={data.run.managerId} session={data.session} />;
  // Docked, the headline sits under the title row. In the drawer it comes first and the title row's button goes below the tiles.
  const header = (
    <OverviewHeader widgets={["session" as DockItemId, ...available]} hidden={hidden} states={states} titled={docked}
      line={docked && line} news={waiting.length} onNews={join}
      onShow={(id, on) => show(id, on)} onMove={(id, delta) => step(id, delta, available)} onReset={reset} changed={changed}>
      {docked && headline}
    </OverviewHeader>
  );
  return (
    <>
      {docked ? header : <div className="flex flex-col gap-1">{headline}{line}</div>}
      <p role="status" className="sr-only">{moved}</p>
      {!gone && <TokenSaverLine root={data.root} />}
      {!gone && <SuggestionLine unused={unused} onWidget={(id, on) => show(id, on, false)} />}
      {/* The Needs you card gone at zero leaves what it still has to offer. */}
      {!gone && !inRail && visible.includes("needs") && !drawn.includes("needs") && brief.foot}
      <div className="@container">
        <div className="grid grid-cols-1 gap-2 @min-[19rem]:grid-cols-2">
          {shown.map((id) => (
            <DockCard key={id} id={id} title={titleOf(id)} count={view(id).count} meta={view(id).meta} head={view(id).head} tool={view(id).tool} menu={menu(id)} anchor={parts(id)[1]}
              collapsed={!isOpen(id)} onToggle={toggle} reorder={reorderFor(id, shown)} chat={data.run.managerId} unread={view(id).facts.unread}>{view(id).body}</DockCard>
          ))}
          {tiles.map((id) => {
            if (listed(id)) return <NeedsListedTile key={id} title={titleOf(id)} count={brief.count} wide={full.has(id)} controls={<CardControls><span className={cn("flex items-center gap-1", ON_HOVER)}>{menu(id)}</span></CardControls>} />;
            const open = isOpen(id);
            const tool = open ? view(id).tool : undefined;
            return (
              <DockTile key={id} id={id} title={titleOf(id)} head={view(id).head} fact={fact(id)} count={view(id).count} warn={view(id).warn ?? view(id).count?.warn} open={open} wide={full.has(id)} onToggle={toggle} anchor={parts(id)[1]} pending={view(id).facts.loading}
                controls={<CardControls><span className={cn("flex items-center gap-1", !open && ON_HOVER)}>{tool}{menu(id)}</span></CardControls>}>
                {view(id).body}
              </DockTile>
            );
          })}
        </div>
      </div>
      {list.map((id) => view(id).toast && <div key={id}>{view(id).toast}</div>)}
      {hid && <UndoToast toast={hid} onUndo={() => { show(hid.ids, true, hid.kept); setHid(null); }} onClose={closeHid} />}
      {visible.length === 0 && <p className="text-xs text-muted-foreground">{t.allHidden}</p>}
      {!docked && header}
      {expanded && (
        <ExpandedOverlay id={expanded} title={titles[expanded]} onClose={closeExpanded} actions={expanded === "files" ? <ViewToggle view={prefs.view} onChange={prefs.setView} /> : bigSearched ? bigSearch.button : undefined}>
          <ExpandedBody id={expanded} data={data} files={prefs} search={bigSearch} />
        </ExpandedOverlay>
      )}
    </>
  );
}

/**
 * The chat's dock: a column of cards for what crowded the top bar and the bottom strip. `docked` makes it the `aside` in the gutter
 * beside the chat (340 px, or the width the owner dragged its left edge to); otherwise it is the plain body of the drawer.
 * Both carry the id the status line and the Overview button control.
 */
export function ChatDock({ docked, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean }) {
  const size = useDockWidth();
  const box = useRef<HTMLElement>(null);
  const cards = <DockCards {...data} docked={docked} box={box} focus={focus} onFocused={onFocused} />;
  if (!docked) return <div ref={box as RefObject<HTMLDivElement>} id={DOCK_ID} className="flex flex-col gap-3 p-4">{cards}</div>;
  return (
    <div style={{ width: size.width, maxWidth: `calc(100% - ${CHAT_MIN_PX}px)` }} className="relative flex min-h-0 flex-none">
      <aside ref={box} id={DOCK_ID} aria-label={SAY().overview} className="flex min-h-0 w-full min-w-0 flex-col gap-3 overflow-y-auto border-l p-3">{cards}</aside>
      <DockResizeHandle width={size.width} onChange={size.set} onReset={size.reset} />
    </div>
  );
}
