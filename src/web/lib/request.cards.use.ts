// The live cards of the chat (docs/plans/live-card.md): held per chat so a reload draws them at once, and where a card's link leads.
import { createElement, Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { RequestCard } from "../../board/request.card.types.ts";
import { needSpot, needTaskIds } from "@/components/needs.row.tsx";
import { nextNotice, type Notice } from "@/components/requests.actions.tsx";
import type { Opened, RowContext } from "@/components/requests.row.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { ACTION_TOAST_MS } from "@/components/workspace.toast.tsx";
import { keepRef } from "./api.client.ts";
import type { BoardState } from "./board.client.ts";
import { useHeld } from "./held.use.ts";
import { lazyPage } from "./lazy.page.tsx";
import { getNeeds } from "./needs.store.ts";
import { useNow } from "./now.ts";
import type { OpenRequest, RequestRef } from "./request.open.ts";
import type { RequestStates, Said } from "./request.state.ts";
import { readDetail } from "./requests.store.ts";
import { REQUEST_WORDS } from "./requests.words.ts";
import { spotlight } from "./spotlight.ts";
import { heldName, useDockRead } from "./workspace.dock.read.ts";
import { taskText } from "./workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { notYet: "This request cannot be shown here yet.", all: "Open My requests" },
  { notYet: "Permintaan ini belum bisa ditampilkan di sini.", all: "Buka Permintaan saya" },
);

/** How often a request no card carries is read again while its window is open, so what was decided there shows. */
const OFF_CARD_POLL_MS = 5000;

const RequestWindow = lazyPage("RequestWindow", () => import("@/components/requests.window.tsx").then((m) => m.RequestWindow), { quiet: true });
const NONE: readonly RequestCard[] = [];

interface Page {
  /** The chat's own folder: decisions in the request's window are kept under it. */
  project: string;
  hidePaths: boolean | undefined;
  readOnly: boolean;
}

export interface RequestCards {
  /** Undefined until the board or the held copy is there. An unchanged card stays the same object. */
  cards: readonly RequestCard[] | undefined;
  /** When the cards were last read, while they may be out of date. */
  unreadSince: number | undefined;
  /** Shows the request where it can be answered; stable. */
  go: (card: RequestCard) => void;
  /** Opens the window of any request, in a card or not; stable. */
  open: OpenRequest;
  /** For `RequestStateContext`: the same object until the cards or their age change. */
  states: RequestStates;
  /** The request's window, once `go` or `open` needed it. */
  sheet: ReactNode;
}

/** The first match he can see, or reach by the card around it opening. */
const onScreen = (selector: string): HTMLElement | undefined => [...document.querySelectorAll<HTMLElement>(selector)]
  .find((el) => !el.closest("[hidden],[inert],[data-request-card]") && (!!el.closest("details:not([open])") || el.getClientRects().length > 0));

/** Its row under "Needs you" when listed there, else its row in "Your requests"; false when the page shows neither. */
function showOnPage({ row }: RequestCard): boolean {
  const ids = [row.id, row.step?.id];
  const need = getNeeds().view?.items.find((i) => needTaskIds(i).some((id) => ids.includes(id)));
  if (need && onScreen(`[data-spot="${needSpot(need.key)}"]`)) {
    void spotlight(needSpot(need.key));
    return true;
  }
  const line = onScreen(`[data-row="${row.key}"]`);
  if (!line) return false;
  line.dataset.spot = `request:${row.key}`;
  void spotlight(line.dataset.spot);
  return true;
}

interface SheetProps extends Page {
  opened: Opened | null;
  onOpened: (opened: Opened | null) => void;
  cards: readonly RequestCard[];
  stale: boolean;
  from: () => HTMLElement | null;
  /** What was clicked, by row key: the marker's short name and colour. */
  names: ReadonlyMap<string, RequestRef>;
}

/** The request's window over the chat, and the line with Undo for a decision made in it. */
function Sheet({ opened, onOpened, cards, stale, from, names, project, hidePaths, readOnly }: SheetProps) {
  const now = useNow();
  const [notice, setNotice] = useState<ReturnType<typeof nextNotice> | null>(null);
  const close = useCallback(() => setNotice(null), []);
  const tell = useCallback((n: Notice) => setNotice((shown) => nextNotice(shown, n)), []);
  const ctx: RowContext = { project, hidePaths, now, stale, tell: readOnly ? undefined : tell, open: onOpened };
  // A request no card carries (closed, older, another chat's) is read by its number.
  const key = opened?.key;
  const absent = !!key?.startsWith("T:") && !cards.some((c) => c.row.key === key);
  const id = absent ? key!.slice(2) : "";
  const read = useDockRead(() => readDetail(Number(id)), { on: absent, ms: OFF_CARD_POLL_MS, key: id, name: "card:request.detail" });
  const fetched = absent && read.data?.row?.key === key ? read.data!.row : undefined;
  const rows = [...cards.map((c) => c.row), ...(fetched ? [fetched] : [])];
  const t = REQUEST_WORDS();
  const line = "flex flex-wrap items-center gap-2 px-3 py-3 text-xs";
  const missing = !absent || fetched ? undefined : {
    title: taskText(names.get(key!)?.name ?? `T-${id}`, hidePaths),
    body: read.fail
      ? createElement("div", { role: "alert", className: `${line} text-tone-danger-fg` },
        createElement("span", null, t.detailFailed),
        createElement(Button, { type: "button", size: "xs", variant: "outline", className: "max-sm:h-11", onClick: () => void read.reload() }, t.retry))
      // Read just now and no row in it: a host older than the page.
      : read.data && !read.restored
        ? createElement("p", { role: "status", className: `${line} text-muted-foreground` }, SAY().notYet,
          createElement("a", { href: "#/requests", className: "rounded-sm underline underline-offset-2 hover:text-foreground focus-ring max-sm:leading-[2.75rem]" }, SAY().all))
        : createElement("p", { role: "status", className: `${line} text-muted-foreground` }, t.loading),
  };
  return createElement(Fragment, null,
    createElement(RequestWindow, { opened, onOpened, rows, ctx, opener: from, missing, names }),
    notice && createElement(Toast, { key: notice.n, tone: notice.tone, onClose: close, autoDismissMs: ACTION_TOAST_MS, action: notice.undo && { label: REQUEST_WORDS().undo, onClick: notice.undo }, children: notice.text }));
}

/** The cards of `chat` from its board; a board without cards (older host, failed part) has none. */
export function useRequestCards(chat: string, { board, error }: Pick<BoardState, "board" | "error">, page: Page): RequestCards {
  const held = useHeld<readonly RequestCard[]>(heldName("card:request.cards", chat));
  const { hold } = held;
  const live = board ? board.cards ?? NONE : undefined;
  const cards = useMemo(() => (live ? live.map((c) => keepRef(held.data?.find((o) => o.row.key === c.row.key), c)) : held.data), [live, held.data]);
  useEffect(() => { if (board && cards) hold(cards); }, [board, hold]);
  const unreadSince = held.restored || error ? held.okAt : undefined;
  // Held here, not in the block: what was decided under a report stays said when its row is drawn anew or its card leaves.
  const [said, setSaid] = useState<ReadonlyMap<number, Said>>(() => new Map());
  const say = useCallback((id: number, next: (before: Said | undefined) => Said) => setSaid((all) => new Map(all).set(id, next(all.get(id)))), []);
  const project = page.readOnly ? undefined : page.project;
  const states = useMemo<RequestStates>(() => ({ cards: cards ?? NONE, unreadSince, project, said, say }), [cards, unreadSince, project, said]);
  // Undefined: never opened, so the window is not loaded.
  const [opened, setOpened] = useState<Opened | null>();
  const from = useRef<HTMLElement | null>(null);
  const go = useCallback((card: RequestCard) => {
    if (showOnPage(card)) return;
    from.current = document.activeElement as HTMLElement | null;
    setOpened({ key: card.row.key, keys: [card.row.key] });
  }, []);
  const names = useRef<ReadonlyMap<string, RequestRef>>(new Map());
  const open = useCallback<OpenRequest>((request, walk, opener) => {
    // In the order they stand, once each.
    const list = walk?.some((r) => r.id === request.id) ? walk : [request];
    names.current = new Map(list.map((r) => [`T:${r.id}`, r]));
    from.current = opener ?? (document.activeElement as HTMLElement | null);
    setOpened({ key: `T:${request.id}`, keys: [...names.current.keys()] });
  }, []);
  const sheet = opened === undefined ? null
    : createElement(Sheet, { ...page, opened, onOpened: setOpened, cards: cards ?? NONE, stale: held.restored, from: () => from.current, names: names.current });
  return { cards, unreadSince, go, open, states, sheet };
}
