import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from "react";
import { RailVerdict } from "@/components/central.today.tsx";
import { UndoToast } from "@/components/workspace.toast.tsx";
import { countText, DockCard, dockCardDomId } from "@/components/workspace.dock.cards.tsx";
import { EyeOff } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { useCards, type DockData } from "@/components/workspace.dock.data.tsx";
import { DockTile } from "@/components/workspace.dock.tile.tsx";
import { NeedsListedTile } from "@/components/workspace.dock.needs.tile.tsx";
import { CardMenu } from "@/components/workspace.dock.menu.tsx";
import { useKeptBlocks } from "@/components/workspace.dock.kept.ts";
import { Headline } from "@/components/workspace.dock.headline.tsx";
import { SessionLine } from "@/components/workspace.dock.session.tsx";
import { findVideo, useVideo, videoSeen } from "@/lib/video.widget.ts";
import { FIND_WORDS, useCardSearch } from "@/components/search.results.tsx";
import { TokenSaverLine } from "@/components/workspace.dock.saver.tsx";
import { SuggestionLine } from "@/components/workspace.dock.suggestion.tsx";
import { DockResizeHandle, useDockWidth } from "@/components/dock.resize.tsx";
import { useCardHeights } from "@/components/dock.card.height.tsx";
import { ExpandedOverlay } from "@/components/dock.expand.tsx";
import { ExpandedBody } from "@/components/dock.expanded.body.tsx";
import { ViewToggle } from "@/components/files.toolbar.tsx";
import { OverviewHeader } from "@/components/workspace.dock.customize.tsx";
import { cn } from "@/lib/cn.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { useHeld } from "@/lib/held.use.ts";
import { useDockOrder } from "@/lib/workspace.dock.reorder.ts";
import { asDrawn } from "@/lib/workspace.dock.order.ts";
import { placeOf, serverGone, spans, weightOf, widgetState } from "@/lib/workspace.dock.rule.ts";
import { useSettled } from "@/lib/workspace.dock.settle.ts";
import { useUnusedWidget } from "@/lib/workspace.dock.usage.ts";
import { verdict } from "@/lib/workspace.dock.verdict.ts";
import { CHAT_MIN_PX, DOCK_ID, dockTitles, readCollapsed, readOpenTiles, writeCollapsed, writeOpenTiles, type DockAsk, type DockCardId, type DockItemId } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

export type { DockData };

const SAY = words(
  {
    overview: "Overview", nothing: "Nothing now", unknown: "Couldn't check", hidden: (title: string) => `${title} hidden`, allHidden: "All widgets are hidden. Use Customize widgets to show them again.",
    gone: (at: string | null) => `claude-manager does not answer. ${at ? `This is as of ${at}.` : "Nothing could be read yet."} Trying again…`,
  },
  {
    overview: "Overview", nothing: "Belum ada", unknown: "Tidak bisa memeriksa", hidden: (title) => `${title} disembunyikan`, allHidden: "Semua widget disembunyikan. Buka Atur widget untuk menampilkannya lagi.",
    gone: (at) => `claude-manager tidak merespons. ${at ? `Ini data per ${at}.` : "Belum ada data yang bisa dibaca."} Mencoba lagi…`,
  },
);

/** Scrolls to a card, opened; null when it is not on the page. */
function scrollToCard(id: DockCardId, block: "nearest" | "start"): HTMLElement | null {
  const card = document.getElementById(dockCardDomId(id));
  if (!card) return null;
  if (card instanceof HTMLDetailsElement) card.open = true;
  card.scrollIntoView({ block, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  return card;
}
/** Its title takes the focus; on Central the Needs you card is itself a button. */
const focusCard = (card: HTMLElement) => (card.querySelector("summary") ?? card).focus({ preventScroll: true });

/** Moves the focus to what runs: the Working now card, opened; with nothing running to the column's first control, at its top. */
export function focusWorkingCard(): void {
  const card = scrollToCard("now", "nearest");
  if (card) focusCard(card);
  else document.getElementById(DOCK_ID)?.querySelector<HTMLElement>("summary, button")?.focus({ preventScroll: true });
}

/** The ring on the card a link opened. */
const MARK = ["ring-2", "ring-ring"];
const MARK_MS = 2000;
/** What says that he reads or does something himself: the card is not scrolled to again. */
const HIS_OWN = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/**
 * A link's card, at the top of the column with the focus and a ring: once it is `ready` (drawn and open), and scrolled to once more
 * when its first load ends, for what it then holds moves it. `done` ends the request.
 */
function useCardAsked(card: DockCardId | null, ready: boolean, loadingOf: (id: DockCardId) => boolean, done?: () => void) {
  const [settling, setSettling] = useState<DockCardId | null>(null);
  const marked = useRef<HTMLElement | null>(null);
  const bring = useCallback((id: DockCardId) => {
    const before = marked.current;
    document.getElementById(dockCardDomId(id))?.classList.add("scroll-mt-1"); // room for the ring at the column's edge
    const el = scrollToCard(id, "start");
    if (!el || el === before) return; // a card with news is another element than its tile: that one is marked again
    marked.current = el;
    focusCard(el);
    el.classList.add(...MARK);
    setTimeout(() => el.classList.remove(...MARK), MARK_MS);
  }, []);
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => {
    if (!card || !ready) return;
    const f = requestAnimationFrame(() => {
      marked.current = null;
      bring(card);
      setSettling(loadingOf(card) ? card : null);
      done?.();
    });
    return () => cancelAnimationFrame(f);
  }, [card, ready, bring, done]);
  const loading = settling !== null && loadingOf(settling);
  useEffect(() => {
    if (!settling) return;
    const stop = () => setSettling(null);
    const f = loading ? 0 : requestAnimationFrame(() => { bring(settling); stop(); });
    for (const type of HIS_OWN) document.addEventListener(type, stop, { capture: true, passive: true });
    return () => {
      cancelAnimationFrame(f);
      for (const type of HIS_OWN) document.removeEventListener(type, stop, { capture: true });
    };
  }, [settling, loading, bring]);
}

/** An explicit request to bring up a card, and the callback once it is done. */
interface DockFocus { focus?: DockAsk | null; onFocused?: () => void }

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
 * request) moves the focus once, to Working now or to the card a link names.
 */
function DockCards({ docked, box, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean; box: RefObject<HTMLElement | null> }) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [opened, setOpened] = useState(readOpenTiles);
  const layer = useHeld<DockCardId | null>("ui:dock.expanded");
  const expanded = layer.data ?? null;
  const setExpanded = layer.hold;
  // The card just hidden from its menu, while Undo is offered.
  const [hid, setHid] = useState<{ text: string; id: DockCardId; kept: boolean } | null>(null);
  const closeHid = useCallback(() => setHid(null), []);
  // One frame later: in the drawer the dialog opens after its children mount, and a closed dialog cannot take focus.
  useEffect(() => {
    if (!focus || focus.link) return;
    const f = requestAnimationFrame(() => { focusWorkingCard(); onFocused?.(); });
    return () => cancelAnimationFrame(f);
  }, [focus, onFocused]);
  const { order, placed, hidden, kept, said: moved, reorderFor, step, show, reset, changed } = useDockOrder();
  const video = useVideo();
  const heights = useCardHeights();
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
  const { cards, prefs, brief, due, reminders, stuck, connection, ready, working, waiting: waits } = useCards(data, (id) => !visible.includes(id), docked, !opened.includes("browser"));
  // The expanded layer's own search, apart from the card's behind it.
  const bigSearch = useCardSearch(expanded === "work" ? FIND_WORDS().tasks : FIND_WORDS().requests);
  const bigSearched = expanded === "requests" ? !!data.root : expanded === "work" && !!data.board?.steps.length;
  const t = SAY();
  const titles = dockTitles();
  const place = (id: DockCardId) => placeOf(cards[id].facts, id !== "needs" || kept.includes(id));
  const gone = serverGone(visible.map((id) => cards[id].facts));
  const wanted = visible.filter((id) => place(id) !== "none");
  // On Central the rail's "Today" says and lists what waits (central.today.tsx): the same question is asked once.
  const inRail = useContext(RailVerdict);
  const listed = (id: DockCardId) => inRail && id === "needs" && brief.count > 0;
  const { was, note } = useKeptBlocks(data.run.managerId);
  const blocks = wanted.filter((id) => !listed(id) && weightOf(id, cards[id].facts, was.includes(id)) === "block");
  useEffect(() => note(visible.map((id) => ({ id, facts: cards[id].facts, block: blocks.includes(id) }))));
  const { shown: settled, waiting, join } = useSettled(box, blocks, [...kept, "video"], !visible.some((id) => cards[id].facts.loading));
  const shown = visible.filter((id) => settled.includes(id) && !listed(id));
  const tiles = wanted.filter((id) => !shown.includes(id));
  // His order once he has moved a card; until then blocks stand first.
  const drawn = placed ? visible.filter((id) => shown.includes(id) || tiles.includes(id)) : [...shown, ...tiles];
  const listing = asDrawn(order, drawn).filter((id) => available.includes(id));
  const unused = useUnusedWidget(box, drawn, [...kept, "video"]);
  const isOpen = (id: DockCardId) => (shown.includes(id) ? !collapsed.includes(id) : opened.includes(id));
  const toggle = (id: DockCardId, open: boolean, block = shown.includes(id)) => {
    const without = (c: readonly DockCardId[]) => c.filter((x) => x !== id);
    if (block) setCollapsed((c) => { const next = open ? without(c) : [...without(c), id]; writeCollapsed(next); return next; });
    else setOpened((o) => { const next = open ? [...without(o), id] : without(o); writeOpenTiles(next); return next; });
  };
  // A link names a card: shown again and opened as if he had pressed it. One with nothing to stand on is let go.
  const asked = focus?.link ? focus.card : null;
  const there = asked !== null && drawn.includes(asked);
  const away = asked !== null && hidden.includes(asked) && available.includes(asked);
  const reading = asked !== null && cards[asked].facts.loading;
  const askedOpen = there && (listed(asked) || isOpen(asked));
  useEffect(() => {
    if (!focus?.link) return;
    if (asked && away) show(asked, true, false);
    else if (!asked || !there) { if (!reading) onFocused?.(); }
    else if (!listed(asked)) {
      const block = shown.includes(asked);
      // While it reads both ways: what comes can make a tile a block, or the other way round.
      if ((block || reading) && collapsed.includes(asked)) toggle(asked, true, true);
      if ((!block || reading) && !opened.includes(asked)) toggle(asked, true, false);
    }
  }, [focus, asked, away, there, reading, askedOpen, onFocused]);
  useCardAsked(asked, askedOpen, (id) => cards[id].facts.loading === true, onFocused);
  const full = spans(drawn.map((id) => ({ id, wide: shown.includes(id) || (!listed(id) && isOpen(id)) })));
  /** A tile's one live fact: never "nothing" while that is not known. */
  const fact = (id: DockCardId): string | undefined => {
    const { facts, meta, count, unread } = cards[id];
    if (facts.loading) return unread;
    if (facts.fail && (!facts.fail.offline || !facts.content)) return t.unknown;
    return meta || (count && count.n > 0 ? `${countText(count)} ${count.n === 1 ? count.one : count.many}` : t.nothing);
  };
  const menu = (id: DockCardId) => (
    <CardMenu id={id} title={titles[id]}
      reorder={reorderFor(id, drawn)}
      onExpand={docked && id !== "needs" && id !== "since" && id !== "video" ? () => setExpanded(id) : undefined}
      onAuto={heights.heightOf(id) !== undefined && !listed(id) && isOpen(id) ? () => heights.clear(id) : undefined}
      onHide={id === "needs" ? undefined : () => hide(id)} />
  );
  const sizing = (id: DockCardId) => ({ height: heights.heightOf(id), onHeight: (px: number | null, persist: boolean) => (px === null ? heights.clear(id) : heights.set(id, px, persist)) });
  const hide = (id: DockCardId) => {
    setHid({ text: t.hidden(titles[id]), id, kept: kept.includes(id) });
    show(id, false);
  };
  const closeExpanded = () => {
    setExpanded(null);
    bigSearch.close();
  };
  const states = Object.fromEntries(visible.map((id) => [id, widgetState(drawn.includes(id) && place(id) === "card", waiting.includes(id), cards[id].facts.loading || cards[id].facts.unread)]));
  // Nothing to speak of at all: no card has something to show, nothing was spent, no step on the board.
  const empty = !available.some((id) => cards[id].facts.content && !cards[id].facts.still) && !((data.session.costUsd ?? 0) > 0) && !data.board?.steps.length && !brief.foot;
  const headline = gone ? <ServerGone since={gone.since} /> : inRail ? null : (
    <Headline onLeave={data.onLeave} project={data.root} {...verdict({ waits: Math.max(brief.count, waits), working, due, stuck, connection, ready, reminders, allClear: brief.allClear, loading: brief.loading, empty, readOnly: data.run.readOnly === true, note: brief.note })} />
  );
  const line = !hidden.includes("session") && <SessionLine chat={data.run.managerId} session={data.session} />;
  // Docked, the headline sits under the title row. In the drawer it comes first and the title row's button goes below the tiles.
  const header = (
    <OverviewHeader widgets={["session" as DockItemId, ...listing]} hidden={hidden} states={states} titled={docked}
      line={docked && line} news={waiting.length} onNews={join}
      onShow={(id, on) => show(id, on)} onMove={(id, delta) => step(id, delta, listing, drawn)} onReset={() => { reset(); heights.clearAll(); }} changed={changed || heights.any}>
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
          {drawn.map((id) => {
            if (listed(id)) return <NeedsListedTile key={id} title={titles[id]} count={brief.count} wide={full.has(id)} menu={menu(id)} reorder={reorderFor(id, drawn)} />;
            const open = isOpen(id);
            const { head, count, meta, metaTitle, privateMeta, warn, tool, facts, body } = cards[id];
            if (shown.includes(id)) return (
              <DockCard key={id} {...sizing(id)} id={id} title={titles[id]} count={count} meta={meta} metaTitle={metaTitle} privateMeta={privateMeta} warn={warn} head={head} tool={tool} menu={menu(id)}
                collapsed={!open} onToggle={toggle} reorder={reorderFor(id, drawn)} chat={data.run.managerId} unread={facts.unread}>{body}</DockCard>
            );
            return (
              <DockTile key={id} {...sizing(id)} id={id} title={titles[id]} head={head} fact={fact(id)} privateMeta={privateMeta} count={count} warn={warn ?? count?.warn} open={open} wide={full.has(id)} onToggle={toggle} pending={facts.loading}
                tool={open ? tool : undefined} menu={menu(id)} reorder={reorderFor(id, drawn)}>
                {body}
              </DockTile>
            );
          })}
        </div>
      </div>
      {visible.map((id) => cards[id].toast && <div key={id}>{cards[id].toast}</div>)}
      {hid && <UndoToast toast={hid} onUndo={() => { show(hid.id, true, hid.kept); setHid(null); }} onClose={closeHid} />}
      {visible.length === 0 && <p className="text-xs text-muted-foreground"><Mark icon={EyeOff} />{t.allHidden}</p>}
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
