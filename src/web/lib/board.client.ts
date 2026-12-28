// Reads of the Work board (GET /api/managers/:id/board) and the hook that keeps it fresh.
import { useEffect, useRef, useState } from "react";
import type { Board } from "../../board/board.types.ts";
import { onWork } from "./needs.store.ts";
import { readQueued } from "./read.queued.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";

/** How long to wait before the one retry when the closing card is older than the turn end (the Stop hook may still be writing it). */
export const CARD_RETRY_MS = 2_000;

export const boardPath = (id: string) => `/api/managers/${encodeURIComponent(id)}/board`;
export const fetchBoard = (id: string) => apiJson<Board>("GET", boardPath(id));

/** The card the board held when a turn ended (`null` = it had none). Host time on both sides: the browser clock never enters. */
export interface BeforeTurn { cardAt: string | null }

/** True when a turn ended and the board still shows no card, or the very card it showed before the turn: the Stop hook has not written the new one yet. */
export function cardIsStale(board: Board, before: BeforeTurn | null): boolean {
  if (before === null) return false;
  return !board.card || board.card.at === before.cardAt;
}

/** Loads the board; when its card is not newer than the turn end, waits once and loads again. The second answer wins, stale or not. */
export async function loadBoard(
  load: () => Promise<Board>, before: BeforeTurn | null, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Board> {
  const first = await load();
  if (!cardIsStale(first, before)) return first;
  await wait(CARD_RETRY_MS);
  return load();
}

/** What makes the board worth reading again: the count of ended turns and a digest of the workers' states. */
export interface BoardKey { turns: number; workers: string }

/** A `work` event concerns this chat's board: it names the chat (a task, a worker, an answer), or no chat in particular. */
export const touchesBoard = (id: string, changed: readonly string[]): boolean => !changed.length || changed.includes(id);

export interface BoardState { board: Board | null; error: string | null; loading: boolean }

/** The manager's board, read on mount, after every turn end, when a worker changes and when the host says its work changed; a card no newer than the one before the turn gets one retry after 2 s. */
export function useBoard(id: string | undefined, key: BoardKey, enabled = true): BoardState {
  const [state, setState] = useState<BoardState>({ board: null, error: null, loading: true });
  const lastCardAt = useRef<string | null>(null);
  const seen = useRef<{ id?: string; turns: number; before: BeforeTurn | null }>({ turns: key.turns, before: null });
  // A turn end is a change of the count (not the mount): remember which card was showing, to tell the new one from it.
  if (seen.current.id !== id) { seen.current = { id, turns: key.turns, before: null }; lastCardAt.current = null; }
  else if (seen.current.turns !== key.turns) seen.current = { id, turns: key.turns, before: { cardAt: lastCardAt.current } };
  const before = seen.current.before;
  useEffect(() => {
    if (!id || !enabled) return;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    loadBoard(() => fetchBoard(id), before).then(
      (board) => { if (alive) { lastCardAt.current = board.card?.at ?? null; setState({ board, error: null, loading: false }); } },
      (e: unknown) => { if (alive) setState((s) => ({ ...s, error: whyFailed(e), loading: false })); },
    );
    const again = readQueued(async () => {
      if (!alive) return;
      await fetchBoard(id).then(
        (board) => { if (alive) setState((s) => ({ board, error: null, loading: s.loading })); },
        (e: unknown) => { if (alive) setState((s) => ({ ...s, error: whyFailed(e) })); },
      );
    });
    const off = onWork((ids) => { if (touchesBoard(id, ids)) again(); });
    return () => { alive = false; off(); };
  }, [id, enabled, key.turns, key.workers]);
  return state;
}
