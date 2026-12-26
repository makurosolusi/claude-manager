// What the chat's one hover card shows (docs/plans/hover-cards.md), and where it stands. A lazy chunk: nothing here is part
// of the first load. A target with nothing to say draws no card at all.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { RequestCard } from "../../board/request.card.types.ts";
import type { WorkerStatus, WorkerView } from "../../host/workers.types.ts";
import type { FileInfo } from "../../server/files.serve.api.ts";
import { PathPreview } from "@/components/chat.preview.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SourceList } from "@/components/sources.chip.tsx";
import { authedFetch, lookupPath } from "@/lib/chat.paths.lookup.ts";
import { hostOf, type LinkCard, type Source } from "@/lib/markdown.sources.ts";
import { cardLines } from "@/lib/request.card.ts";
import { tooltipAt, TOOLTIP_GAP_PX } from "@/lib/tooltip.place.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

/** What the cards read of the chat; all of it is already held by the page. */
export interface HoverData {
  /** The chat's Claude session: whose transcript the link endpoint reads. */
  session: string;
  root: string | undefined;
  hidePaths: boolean | undefined;
  cards: readonly RequestCard[] | undefined;
  unreadSince: number | undefined;
  workers: readonly WorkerView[] | null;
}

export interface HoverCardProps {
  target: HTMLElement;
  data: HoverData;
  /** The drawn card, so the host can tell a press or a scroll inside it apart. */
  cardRef: RefObject<HTMLDivElement | null>;
  onStay: () => void;
  onLeave: () => void;
  /** The target was removed or moved. */
  onGone: () => void;
}

const SAY = words(
  {
    since: { running: "Working since", stopping: "Stopping, started", paused: "Paused, started", stopped: "Stopped", completed: "Finished", failed: "Failed" } as Record<WorkerStatus, string>,
  },
  {
    since: { running: "Bekerja sejak", stopping: "Sedang dihentikan, mulai", paused: "Dijeda, mulai", stopped: "Dihentikan", completed: "Selesai", failed: "Gagal" },
  },
);

const CARD_URL = "/api/links/card";
const EDGE_PX = 8;
/** Room kept for the arrow from the card's corners. */
const ARROW_INSET_PX = 12;
/** A target that shifted further than this (a reply growing above it) no longer has the card beside it. */
const MOVED_PX = 2;
const NARROW = "w-[min(20rem,calc(100vw-1rem))]";
const WIDE = "w-[min(28rem,calc(100vw-1rem))]";

const answers = new Map<string, Promise<LinkCard | null>>();
/** Forgets every answer (tests). */
export const resetLinkCache = (): void => answers.clear();

/** One answer of the link endpoint, kept per address; null when it has none, which the card passes over silently. */
function ask(session: string, url: string, quick: boolean): Promise<LinkCard | null> {
  const query = new URLSearchParams({ session, url, ...(quick ? { page: "0" } : {}) });
  const key = query.toString();
  const hit = answers.get(key);
  if (hit) return hit;
  const answer = authedFetch(`${CARD_URL}?${query}`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`GET ${CARD_URL} failed (${res.status})`);
      return (await res.json()) as LinkCard;
    })
    .catch((err: Error) => {
      answers.delete(key); // asked again next time
      console.warn(`link card for ${hostOf(url)}: ${err.message}`);
      return null;
    });
  answers.set(key, answer);
  return answer;
}

/** What is known about each address: first what the chat holds, then what the page says. */
function useLinkCards(session: string, urls: readonly string[]): ReadonlyMap<string, LinkCard> {
  const [cards, setCards] = useState<ReadonlyMap<string, LinkCard>>(new Map());
  useEffect(() => {
    let live = true;
    const keep = (url: string, card: LinkCard | null) => { if (live && card) setCards((had) => new Map(had).set(url, card)); };
    for (const url of urls) {
      void ask(session, url, true).then((quick) => {
        keep(url, quick);
        return ask(session, url, false).then((full) => keep(url, full));
      });
    }
    return () => { live = false; };
  }, []);
  return cards;
}

interface ShellProps extends HoverCardProps {
  /** Height the card will have once filled in: it picks its side with this, so it never has to change sides. */
  reserve: number;
  width?: string;
  /** False for a card that holds links of its own: it is no tooltip. */
  tip?: boolean;
  children: ReactNode;
}

/** The card itself, in the top layer beside its target: above it where it fits, anchored at the edge nearest the target. */
function Shell({ target, cardRef, onStay, onLeave, onGone, reserve, width = NARROW, tip = true, children }: ShellProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = cardRef.current;
    const inner = box.current;
    if (!el || !inner) return;
    el.showPopover?.();
    const rects = target.getClientRects();
    const first = rects[0] ?? target.getBoundingClientRect();
    const last = rects[rects.length - 1] ?? first;
    const size = { width: el.offsetWidth, height: Math.max(el.offsetHeight, reserve) };
    const view = { width: window.innerWidth, height: window.innerHeight };
    // Start-aligned with the target: `tooltipAt` aligns to the right edge it is given.
    const at = tooltipAt({ top: first.top, bottom: last.bottom, left: first.left, right: first.left + size.width }, size, view, "top", EDGE_PX);
    const roomBelow = view.height - last.bottom;
    const above = at.top < first.top || (size.height > roomBelow && first.top > roomBelow);
    const near = above ? first : last;
    el.style.left = `${at.left}px`;
    el.style.top = above ? "auto" : `${near.bottom + TOOLTIP_GAP_PX}px`;
    el.style.bottom = above ? `${view.height - near.top + TOOLTIP_GAP_PX}px` : "auto";
    inner.style.maxHeight = `${(above ? near.top : view.height - near.bottom) - TOOLTIP_GAP_PX - EDGE_PX}px`;
    const point = arrow.current!;
    point.style.left = `${Math.max(ARROW_INSET_PX, Math.min((near.left + near.right) / 2 - at.left, size.width - ARROW_INSET_PX)) - 4}px`;
    point.style.top = above ? "auto" : "-4px";
    point.style.bottom = above ? "-4px" : "auto";
  }, [target]);

  // The browser's own tooltip would lie over the card; it comes back when the card goes.
  useEffect(() => {
    const title = target.getAttribute("title");
    if (title !== null) target.setAttribute("title", "");
    const described = target.getAttribute("aria-describedby");
    if (tip) target.setAttribute("aria-describedby", id);
    return () => {
      if (title !== null && target.getAttribute("title") === "") target.setAttribute("title", title);
      if (!tip) return;
      if (described === null) target.removeAttribute("aria-describedby");
      else target.setAttribute("aria-describedby", described);
    };
  }, [target]);

  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const from = target.getBoundingClientRect();
    const watch = new MutationObserver(() => {
      const now = target.getBoundingClientRect();
      if (!target.isConnected || Math.abs(now.top - from.top) > MOVED_PX || Math.abs(now.left - from.left) > MOVED_PX) onGone();
    });
    watch.observe(document.body, { childList: true, subtree: true, characterData: true });
    return () => watch.disconnect();
  }, [target]);

  return (
    <div ref={cardRef} id={id} popover="manual" role={tip ? "tooltip" : "group"} onPointerEnter={onStay} onPointerLeave={onLeave} onFocus={onStay} onBlur={onLeave}
      className={`fixed inset-auto m-0 overflow-visible border-0 bg-transparent p-0 text-popover-foreground motion-safe:transition-opacity motion-safe:starting:opacity-0 ${width}`}>
      <span ref={arrow} aria-hidden className="absolute size-2 rotate-45 bg-popover" />
      <div ref={box} className="overflow-auto rounded-lg bg-popover text-left text-sm leading-5 shadow-lg">{children}</div>
    </div>
  );
}

/** An address as it reads in a sentence: without scheme, "www." and the closing slash. */
const bare = (text: string): string => text.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");

function LinkHover(props: HoverCardProps & { href: string }) {
  const { href, target, data } = props;
  const card = useLinkCards(data.session, [href]).get(href);
  // A link that already reads as its address says nothing new without a title or a quote.
  if (bare(target.textContent ?? "") === bare(href) && !card?.title && !card?.description) return null;
  const icon = card?.icon?.startsWith("data:image/") ? card.icon : undefined; // the browser never loads a third-party picture
  return (
    <Shell {...props} reserve={144}>
      <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {icon && <img src={icon} alt="" className="size-3.5 shrink-0 rounded-xs" />}
          <span className="truncate">{card?.site || hostOf(href)}</span>
        </span>
        {card?.title && <span className="truncate font-medium">{card.title}</span>}
        {card?.description && <span className="line-clamp-2 break-words text-muted-foreground">{card.description}</span>}
        <span className="truncate text-xs text-muted-foreground">{href}</span>
      </div>
    </Shell>
  );
}

function SourcesHover(props: HoverCardProps & { sources: Source[] }) {
  const cards = useLinkCards(props.data.session, props.sources.map((s) => s.href));
  return (
    <Shell {...props} reserve={Math.min(props.sources.length, 4) * 80} tip={false}>
      <SourceList sources={props.sources} cards={cards} />
    </Shell>
  );
}

/** The message `target` stands in already shows this file's preview. */
const previewShown = (target: HTMLElement, real: string): boolean =>
  [...(target.closest('[data-select-source="chat"] > li')?.querySelectorAll("figure[data-preview]") ?? [])].some((el) => el.getAttribute("data-preview") === real);

function PathHover(props: HoverCardProps & { path: string }) {
  const { path, target, data } = props;
  const [info, setInfo] = useState<FileInfo | null>(null);
  useEffect(() => {
    if (previewShown(target, path)) return;
    let live = true;
    // The lookup logs why a check failed; then there is simply no card.
    void lookupPath(data.root, path).then((found) => { if (live) setInfo(found); }, () => {});
    return () => { live = false; };
  }, []);
  if (!info || info.dir || !info.preview) return null;
  return (
    <Shell {...props} reserve={288} width={WIDE}>
      {!data.hidePaths && <p className="truncate px-3 pt-2 text-xs text-muted-foreground">{info.real.replace(/[\\/][^\\/]*$/, "")}</p>}
      <div className="p-1"><PathPreview info={info} menu={false} load /></div>
    </Shell>
  );
}

function TopicHover(props: HoverCardProps & { card: RequestCard }) {
  const { card, data } = props;
  const line = cardLines(card, { now: Date.now(), unreadSince: data.unreadSince, hidePaths: data.hidePaths });
  return (
    <Shell {...props} reserve={112}>
      <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
        <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{line.name}</span>
        <span className="text-xs text-muted-foreground">{[line.state, line.age, line.opened].filter(Boolean).join(" · ")}</span>
        {line.body && <span className="line-clamp-3 [overflow-wrap:anywhere]">{[line.body, line.since, line.more].filter(Boolean).join(" · ")}</span>}
      </div>
    </Shell>
  );
}

function HelperHover(props: HoverCardProps & { worker: WorkerView }) {
  const { worker, data } = props;
  return (
    <Shell {...props} reserve={96}>
      <div className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
        <span className="truncate text-xs text-muted-foreground">{worker.name ?? worker.type}</span>
        <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{taskText(worker.description, data.hidePaths)}</span>
        <span className="text-xs text-muted-foreground">{SAY().since[worker.status]} <RelativeTime iso={worker.endedAt ?? worker.startedAt} clock /></span>
      </div>
    </Shell>
  );
}

function sourcesOf(value: string): Source[] {
  try {
    return JSON.parse(value) as Source[];
  } catch (err) {
    console.warn(`hover card: unreadable source list: ${(err as Error).message}`);
    return [];
  }
}

export function HoverCard(props: HoverCardProps): ReactNode {
  const { target, data } = props;
  const value = target.getAttribute("data-card-value") ?? "";
  switch (target.getAttribute("data-card")) {
    case "sources": {
      const sources = sourcesOf(value);
      return sources.length ? <SourcesHover {...props} sources={sources} /> : null;
    }
    case "path": return <PathHover {...props} path={value} />;
    case "topic": {
      const card = data.cards?.find((c) => c.row.key === `T:${value}`);
      return card ? <TopicHover {...props} card={card} /> : null;
    }
    case "helper": {
      const worker = data.workers?.find((w) => w.taskId === value);
      return worker ? <HelperHover {...props} worker={worker} /> : null;
    }
    default: {
      const href = target.getAttribute("href") ?? "";
      return URL.canParse(href) ? <LinkHover {...props} href={href} /> : null;
    }
  }
}
