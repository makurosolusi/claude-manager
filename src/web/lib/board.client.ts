// Reads of the Work board (GET /api/managers/:id/board) and the hook that keeps it fresh.
import { useEffect, useRef, useState } from "react";
import type { Board, BoardSummary } from "../../board/board.types.ts";
import { apiJson, whyFailed } from "./workspace.files.ts";

/** How long to wait before the one retry when the closing card is older than the turn end (the Stop hook may still be writing it). */
export const CARD_RETRY_MS = 2_000;

/** A manager row or a node's manager entry: the summary line the hover and the overview read; absent on an older host. */
export interface WithBoard { board?: BoardSummary }

export const boardPath = (id: string) => `/api/managers/${encodeURIComponent(id)}/board`;
export const fetchBoard = (id: string) => apiJson<Board>("GET", boardPath(id));

/** True when the card does not cover the turn that ended at `turnEndAt` (epoch ms): none yet, or written before it ended. */
export function cardIsStale(board: Board, turnEndAt: number | null): boolean {
  if (turnEndAt === null) return false;
  if (!board.card) return true;
  const at = Date.parse(board.card.at);
  return Number.isNaN(at) || at < turnEndAt;
}

/** Loads the board; when its card is older than the turn end, waits once and loads again. The second answer wins, stale or not. */
export async function loadBoard(
  load: () => Promise<Board>, turnEndAt: number | null, wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<Board> {
  const first = await load();
  if (!cardIsStale(first, turnEndAt)) return first;
  await wait(CARD_RETRY_MS);
  return load();
}

/** What makes the board worth reading again: the count of ended turns and a digest of the workers' states. */
export interface BoardKey { turns: number; workers: string }

export interface BoardState { board: Board | null; error: string | null; loading: boolean }

/** The manager's board, read on mount, after every turn end and when a worker changes; a card older than the turn end gets one retry after 2 s. */
export function useBoard(id: string | undefined, key: BoardKey, enabled = true): BoardState {
  const [state, setState] = useState<BoardState>({ board: null, error: null, loading: true });
  const seen = useRef<{ id?: string; turns: number; at: number | null }>({ turns: key.turns, at: null });
  // The turn end is stamped when the count moves, not on mount: a chat opened later has no turn to wait for.
  if (seen.current.id !== id) seen.current = { id, turns: key.turns, at: null };
  else if (seen.current.turns !== key.turns) seen.current = { id, turns: key.turns, at: Date.now() };
  const turnEndAt = seen.current.at;
  useEffect(() => {
    if (!id || !enabled) return;
    let alive = true;
    setState((s) => ({ ...s, loading: true }));
    loadBoard(() => fetchBoard(id), turnEndAt).then(
      (board) => { if (alive) setState({ board, error: null, loading: false }); },
      (e: unknown) => { if (alive) setState((s) => ({ ...s, error: whyFailed(e), loading: false })); },
    );
    return () => { alive = false; };
  }, [id, enabled, key.turns, key.workers]);
  return state;
}
