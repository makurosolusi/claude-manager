// "Last activity" of the live managers on the Tasks page, read from each manager's Work board. Pure line + one hook.
import { useEffect, useState } from "react";
import type { Board } from "../../board/board.types.ts";
import { fetchBoard } from "./board.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ idle: "Idle" }, { idle: "Menganggur" });

/** Managers listed at most (the newest first); more would push the board down. */
export const ACTIVITY_MAX = 4;
const LINE_MAX = 90;

export interface Activity { id: string; label: string; line: string; stalled: boolean }

/** What a board says is happening: the first running row ("worker: last thing it did"), or "Idle" when nothing runs. */
export function activityOf(id: string, label: string, board: Pick<Board, "now">): Activity {
  const row = board.now.find((r) => !r.stalled) ?? board.now[0];
  const text = row ? `${row.who}: ${row.last}`.replace(/\s+/g, " ").trim() : SAY().idle;
  return { id, label, line: text.length > LINE_MAX ? `${text.slice(0, LINE_MAX - 1)}…` : text, stalled: !!row?.stalled };
}

/** The activity of up to ACTIVITY_MAX managers, read again when `rev` changes (the page's own refresh); a board that cannot be read is skipped. */
export function useLastActivity(managers: readonly { id: string; label: string }[], rev: number): Activity[] {
  const [rows, setRows] = useState<Activity[]>([]);
  const key = managers.slice(0, ACTIVITY_MAX).map((m) => m.id).join(",");
  useEffect(() => {
    let alive = true;
    const picked = managers.slice(0, ACTIVITY_MAX);
    Promise.all(picked.map((m) => fetchBoard(m.id).then((b) => activityOf(m.id, m.label, b), () => null)))
      .then((r) => { if (alive) setRows(r.filter((x): x is Activity => x != null)); });
    return () => { alive = false; };
    // `managers` is a new array every render; the ids in `key` say when it really changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, rev]);
  return rows;
}
